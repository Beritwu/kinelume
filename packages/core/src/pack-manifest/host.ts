// FP36-pack-manifest — the app-level pack host: install / uninstall / list
// (node document §6 items 3 and 4, §9; ACR-FACTORY-FP36-001 §6 items 3 and 4).
//
// The host is the APP-LEVEL installed-pack state (ACR approval condition 1: a
// pack's installed state is app-level, never Project data, no migration in v1).
// It owns a reduced FP35 ToolHost registry and an in-memory map of installed
// packs; it writes no Project truth and deletes no CAS object, ever (AI-02).
//
//   * install (node §6 item 3): validates the manifest, then registers the pack's
//     EXECUTABLE components into the FP35 registry. A capability whose status is
//     not implemented is LISTED but never exposed for selection (it is not
//     registered, node §6 item 2); a `sample` member therefore cannot be selected.
//     A pack never ships a new producer: a producer member may only ENABLE a
//     producer that is already registered repository-owned (else
//     `PACK_NEW_PRODUCER_FORBIDDEN`).
//   * uninstall (node §6 items 3 and 4): removes exactly the entries install
//     registered (and their knowledge references) and nothing else. When an
//     existing revision references one of those entries, the uninstall is
//     REFUSED with a typed error (`PACK_REFERENCED_BY_REVISION`) and nothing is
//     removed (ACR approval condition 5). Install then uninstall leaves the
//     registry snapshot byte-identical to the pre-install state.
//
// Core invariance: the `connection` is READ-ONLY here — it is used only to detect
// a revision that references an installed component; this module has no write
// path into the project store or CAS.
import { getEdgesFrom, getRevision, type ProjectStoreConnection } from "@motion/project-store";

import {
  createToolHostRegistry,
  defineToolHostEntry,
  type ToolHostEntryKind,
  type ToolHostRegistry,
} from "../toolhost/index.js";

import { assertPackManifest } from "./validation.js";
import {
  CapabilityPackError,
  isImplementedStatus,
  type CapabilityPackManifest,
  type PackHostErrorCode,
  type PackImplementationStatus,
} from "./contract.js";

/** One capability a pack exposes, with its honest status and selectability. */
export interface PackCapabilityListing {
  readonly packId: string;
  readonly id: string;
  readonly kind: ToolHostEntryKind;
  readonly version: string;
  readonly implementationStatus: PackImplementationStatus;
  /** `true` iff the capability is implemented and therefore exposed for selection. */
  readonly selectable: boolean;
}

/** What an install registered, enabled, or left unexposed. */
export interface PackInstallReceipt {
  readonly packId: string;
  readonly version: string;
  readonly contentHash: string;
  /** Entries this install REGISTERED into the FP35 registry. */
  readonly installedEntryIds: readonly string[];
  /** Members listed but not exposed (status not implemented). */
  readonly notExposedEntryIds: readonly string[];
  /** Producers this pack ENABLED (already registered; never created here). */
  readonly enabledProducerIds: readonly string[];
  /** Knowledge references the pack carries. */
  readonly knowledgeIds: readonly string[];
  /** Check references the pack carries. */
  readonly checkIds: readonly string[];
}

/** Options for {@link createCapabilityPackHost}. */
export interface PackHostOptions {
  /** A registry to adopt (defaults to a fresh, empty FP35 registry). */
  readonly registry?: ToolHostRegistry;
  /**
   * The project store to READ when checking whether an existing revision
   * references a pack component. Optional for a pure app-level install/uninstall;
   * when absent, uninstall does not perform the revision-reference gate.
   */
  readonly connection?: ProjectStoreConnection;
}

/** An app-level Capability Pack host (node §9). */
export interface CapabilityPackHost {
  /** The current reduced ToolHost registry (rebuilt on uninstall). */
  readonly registry: ToolHostRegistry;
  /** Install a manifest: `installPack(manifestRef) -> InstallReceipt | typed error`. */
  installPack(manifest: unknown): PackInstallReceipt;
  /** Uninstall a pack: `uninstallPack(packId) -> void | typed error`. */
  uninstallPack(packId: string): void;
  /** `listCapabilities() -> entries with implementationStatus`. */
  listCapabilities(): readonly PackCapabilityListing[];
  /** The receipts of the installed packs, in install order. */
  listInstalledPacks(): readonly PackInstallReceipt[];
  /** The installed pack ids, in install order. */
  installedPackIds(): readonly string[];
}

interface InstalledEntryRef {
  readonly id: string;
  readonly kind: ToolHostEntryKind;
  readonly version: string;
}

interface InstalledPackRecord {
  readonly receipt: PackInstallReceipt;
  readonly manifest: CapabilityPackManifest;
  readonly installed: readonly InstalledEntryRef[];
}

/** The endpoint encoding a ToolHost selection records (FP35 `provenance.ts`). */
function selectionEndpoint(entry: InstalledEntryRef): string {
  return `${entry.kind}:${entry.id}@${entry.version}`;
}

/**
 * The revisions that reference one of `entries` through the FP35 environment
 * edge (`renderer_toolchain -> render_job`, `fromNodeId = <kind>:<id>@<version>`).
 * Reads only; sorted for a deterministic diagnostic.
 */
function findReferencingRevisions(
  connection: ProjectStoreConnection,
  entries: readonly InstalledEntryRef[],
): string[] {
  const revisions = new Set<string>();
  for (const entry of entries) {
    for (const edge of getEdgesFrom(connection, "renderer_toolchain", selectionEndpoint(entry))) {
      if (getRevision(connection, edge.revisionId) !== null) {
        revisions.add(edge.revisionId);
      }
    }
  }
  return [...revisions].sort();
}

/** A fresh registry holding every current entry except those in `removeIds`. */
function registryWithout(
  registry: ToolHostRegistry,
  removeIds: readonly string[],
): ToolHostRegistry {
  const next = createToolHostRegistry();
  const remove = new Set(removeIds);
  for (const entry of registry.list()) {
    if (!remove.has(entry.id)) {
      next.registerEntry(entry);
    }
  }
  return next;
}

/**
 * Build an app-level Capability Pack host over a reduced FP35 registry.
 *
 * @throws {CapabilityPackError} on any refused install/uninstall, with a typed code.
 */
export function createCapabilityPackHost(options: PackHostOptions = {}): CapabilityPackHost {
  let current: ToolHostRegistry = options.registry ?? createToolHostRegistry();
  const connection = options.connection;
  const installed = new Map<string, InstalledPackRecord>();

  function fail(code: PackHostErrorCode, message: string): never {
    throw new CapabilityPackError(code, message);
  }

  const host: CapabilityPackHost = {
    get registry(): ToolHostRegistry {
      return current;
    },

    installPack(manifest: unknown): PackInstallReceipt {
      const pack = assertPackManifest(manifest);
      if (installed.has(pack.packId)) {
        fail(
          "PACK_ALREADY_INSTALLED",
          `pack ${JSON.stringify(pack.packId)} is already installed; uninstall it before reinstalling.`,
        );
      }

      // Atomic install staging: validate ALL components and ALL producers onto a
      // cloned registry before committing. Any failure leaves `current` and
      // `installed` 100% untouched (no partial activation, AC-11).
      const staged = createToolHostRegistry();
      for (const existingEntry of current.list()) {
        staged.registerEntry(existingEntry);
      }

      const installedEntryIds: string[] = [];
      const installedRefs: InstalledEntryRef[] = [];
      const notExposedEntryIds: string[] = [];
      const enabledProducerIds: string[] = [];

      for (const member of pack.components) {
        if (!isImplementedStatus(member.implementationStatus)) {
          notExposedEntryIds.push(member.id);
          continue;
        }
        if (staged.has(member.id)) {
          fail(
            "PACK_INSTALL_CONFLICT",
            `entry ${JSON.stringify(member.id)} is already registered; refusing to install pack ${JSON.stringify(pack.packId)}.`,
          );
        }
        const entry = defineToolHostEntry({
          id: member.id,
          kind: "component",
          version: member.version,
          inputSchema: member.inputSchema,
          caps: member.caps,
          effectClass: member.effectClass,
          outOfProcess: false,
          deterministic: member.deterministic,
          hostBinding: member.hostBinding,
        });
        staged.registerEntry(entry);
        installedEntryIds.push(member.id);
        installedRefs.push({ id: member.id, kind: "component", version: member.version });
      }

      for (const member of pack.producers) {
        const existing = staged.get(member.id);
        if (existing === undefined || existing.kind !== "producer") {
          fail(
            "PACK_NEW_PRODUCER_FORBIDDEN",
            `the pack enables producer ${JSON.stringify(member.id)}, which is not already registered ` +
              "repository-owned; a pack may not ship a new producer at install time.",
          );
        }
        if (member.version.length > 0 && existing.version !== member.version) {
          fail(
            "PACK_INSTALL_CONFLICT",
            `producer ${JSON.stringify(member.id)} version mismatch: pack requires ${member.version}, host has ${existing.version}.`,
          );
        }
        enabledProducerIds.push(member.id);
      }

      const receipt: PackInstallReceipt = Object.freeze({
        packId: pack.packId,
        version: pack.version,
        contentHash: pack.contentHash,
        installedEntryIds: Object.freeze([...installedEntryIds]),
        notExposedEntryIds: Object.freeze([...notExposedEntryIds]),
        enabledProducerIds: Object.freeze([...enabledProducerIds]),
        knowledgeIds: Object.freeze(pack.knowledge.map((ref) => ref.id)),
        checkIds: Object.freeze(pack.checks.map((ref) => ref.id)),
      });
      // Commit atomically only after every preflight check passed.
      current = staged;
      installed.set(pack.packId, {
        receipt,
        manifest: pack,
        installed: Object.freeze([...installedRefs]),
      });
      return receipt;
    },

    uninstallPack(packId: string): void {
      const record = installed.get(packId);
      if (record === undefined) {
        fail("PACK_NOT_INSTALLED", `pack ${JSON.stringify(packId)} is not installed.`);
      }
      if (connection !== undefined) {
        const referencing = findReferencingRevisions(connection, record.installed);
        if (referencing.length > 0) {
          fail(
            "PACK_REFERENCED_BY_REVISION",
            `refusing to uninstall pack ${JSON.stringify(packId)}: revision(s) ${referencing.join(", ")} ` +
              "reference its component(s); nothing was removed.",
          );
        }
      }
      current = registryWithout(
        current,
        record.installed.map((entry) => entry.id),
      );
      installed.delete(packId);
    },

    listCapabilities(): readonly PackCapabilityListing[] {
      const listings: PackCapabilityListing[] = [];
      for (const record of installed.values()) {
        for (const member of [...record.manifest.components, ...record.manifest.producers]) {
          listings.push({
            packId: record.manifest.packId,
            id: member.id,
            kind: member.kind,
            version: member.version,
            implementationStatus: member.implementationStatus,
            selectable: isImplementedStatus(member.implementationStatus),
          });
        }
      }
      return Object.freeze(listings);
    },

    listInstalledPacks(): readonly PackInstallReceipt[] {
      return Object.freeze([...installed.values()].map((record) => record.receipt));
    },

    installedPackIds(): readonly string[] {
      return Object.freeze([...installed.keys()]);
    },
  };

  return host;
}
