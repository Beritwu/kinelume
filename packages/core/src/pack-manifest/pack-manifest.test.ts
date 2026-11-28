// FP36-pack-manifest — manifest validation, status gate, content addressing and
// Core-intact install/uninstall tests (node document §10/§11; ACR-FACTORY-FP36-001
// §6 and its approval conditions).
//
// One test-only sample pack fixture is declared here (node §7); it is NOT a
// built-in production pack and carries no style knowledge content (FP40-FP43).
// Its check references point at the real FP37 proving suite.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  computeSnapshotHash,
  getRevision,
  openProjectStore,
  recordEdge,
  runMigrations,
  sha256Prefixed,
  type ProjectStoreConnection,
} from "@motion/project-store";
import { CAPABILITY_IMPLEMENTATION_STATUSES } from "@motion/capability-runtime/manifest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createToolHostRegistry, defineToolHostEntry } from "../toolhost/index.js";
import {
  CapabilityPackError,
  PACK_IMPLEMENTATION_STATUSES,
  PACK_MANIFEST_SCHEMA_VERSION,
  PACK_MEMBER_KINDS,
  assertPackManifest,
  computeMemberContentHash,
  computePackContentHash,
  createCapabilityPackHost,
  validatePackManifest,
  type CapabilityPackManifest,
  type PackCheckRef,
  type PackComponentMember,
  type PackProducerMember,
} from "./index.js";

const PROJECT_ID = "proj-fp36";
const REVISION_ID = "rev-fp36";
const RECORDED_AT = "2026-01-01T00:00:00.000Z";
const CHECK_REF = "packages/renderer-native/src/host-style-packs.integration.test.ts";
const CHECK_ID = "fp37.content-components.frame-purity";
/** The repository root, resolved from this test file (for the real-path check). */
const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

/* ----------------------------------------------------------- test fixtures */

function checkRef(id: string = CHECK_ID, ref: string = CHECK_REF): PackCheckRef {
  return { id, ref, contentHash: sha256Prefixed(`${id}\n${ref}`) };
}

type ComponentInput = Omit<PackComponentMember, "contentHash">;
type ProducerInput = Omit<PackProducerMember, "contentHash">;

function componentMember(input: ComponentInput): PackComponentMember {
  return { ...input, contentHash: computeMemberContentHash(input) };
}

function producerMember(input: ProducerInput): PackProducerMember {
  return { ...input, contentHash: computeMemberContentHash(input) };
}

type ManifestInput = Omit<CapabilityPackManifest, "contentHash">;

function packManifest(input: ManifestInput): CapabilityPackManifest {
  return { ...input, contentHash: computePackContentHash(input) };
}

function baseMeta(
  packId: string,
  root: string,
): Omit<ManifestInput, "components" | "producers" | "checks"> {
  return {
    schemaVersion: PACK_MANIFEST_SCHEMA_VERSION,
    packId,
    version: "1",
    root,
    licence: {
      name: "CC-BY-4.0",
      attribution: "test-only fixture",
      note: "declared, not a legal determination",
    },
    tools: [],
    knowledge: [],
    assets: [],
  };
}

/** The one test-only sample pack fixture (a `wired` pair plus a `sample` member). */
function samplePack(): CapabilityPackManifest {
  const check = checkRef();
  return packManifest({
    ...baseMeta("sample-pack-v1", "packs/sample-pack-v1"),
    checks: [check],
    knowledge: [
      {
        id: "intro",
        ref: "packs/sample-pack-v1/knowledge/intro.md",
        contentHash: sha256Prefixed("intro"),
      },
    ],
    components: [
      componentMember({
        kind: "component",
        id: "content.code",
        version: "1",
        implementationStatus: "wired",
        checks: [check.id],
        hostBinding: "content.code",
        inputSchema: { fields: [{ name: "language", type: "enum", enumValues: ["ts", "js"] }] },
        caps: { maxBytes: 1_048_576, maxWallClockMs: 5000, capabilities: ["content.code"] },
        effectClass: "frame-pure",
        deterministic: true,
      }),
      componentMember({
        kind: "component",
        id: "content.chart",
        version: "1",
        implementationStatus: "wired",
        checks: [check.id],
        hostBinding: "content.chart",
        inputSchema: { fields: [] },
        caps: { maxBytes: 1_048_576, maxWallClockMs: 5000, capabilities: ["content.chart"] },
        effectClass: "frame-pure",
        deterministic: true,
      }),
      componentMember({
        kind: "component",
        id: "content.terminal",
        version: "1",
        implementationStatus: "sample",
        checks: [],
        hostBinding: "content.terminal",
        inputSchema: { fields: [] },
        caps: { maxBytes: 1_048_576, maxWallClockMs: 5000, capabilities: ["content.terminal"] },
        effectClass: "frame-pure",
        deterministic: true,
      }),
    ],
    producers: [],
  });
}

function packWithProducer(): CapabilityPackManifest {
  const check = checkRef("math.check", CHECK_REF);
  return packManifest({
    ...baseMeta("producer-pack-v1", "packs/producer-pack-v1"),
    checks: [check],
    components: [],
    producers: [
      producerMember({
        kind: "producer",
        id: "math-producer",
        version: "1",
        implementationStatus: "wired",
        checks: [check.id],
        inputSchema: { fields: [{ name: "sceneHash", type: "cas-ref", required: true }] },
        caps: { maxBytes: 8_000_000, maxWallClockMs: 60_000, capabilities: ["math-derivation"] },
        effectClass: "cas-output",
        deterministic: true,
      }),
    ],
  });
}

function externalPack(withGateway: boolean, withCost: boolean): CapabilityPackManifest {
  const check = checkRef("gateway.check", CHECK_REF);
  return packManifest({
    ...baseMeta("external-pack-v1", "packs/external-pack-v1"),
    checks: [check],
    components: [
      componentMember({
        kind: "component",
        id: "content.image",
        version: "1",
        implementationStatus: "external",
        checks: [check.id],
        hostBinding: "content.image",
        inputSchema: { fields: [] },
        caps: { maxBytes: 1_048_576, maxWallClockMs: 60_000, capabilities: ["content.image"] },
        effectClass: "gateway-call",
        deterministic: false,
        ...(withGateway ? { gatewayRef: "fp47.default" } : {}),
        ...(withCost ? { costClass: "image.per-call" } : {}),
      }),
    ],
    producers: [],
  });
}

/** Deep-clone a valid manifest so an invalid variant can be tampered. */
function clone(manifest: CapabilityPackManifest): Record<string, unknown> {
  return JSON.parse(JSON.stringify(manifest)) as Record<string, unknown>;
}

function issueCodes(raw: unknown): string[] {
  return validatePackManifest(raw).issues.map((issue) => issue.code);
}

/* --------------------------------------------------------------- the tests */

describe("FP36 §10 — manifest validation and the status gate", () => {
  it("reuses the FP07 implementationStatus vocabulary (no second status source)", () => {
    expect([...PACK_IMPLEMENTATION_STATUSES]).toEqual([...CAPABILITY_IMPLEMENTATION_STATUSES]);
    expect([...PACK_MEMBER_KINDS]).toEqual(["component", "producer"]);
  });

  it("accepts the one sample test-only fixture (and its checks resolve to real files)", () => {
    const result = validatePackManifest(samplePack());
    expect(result.valid).toBe(true);
    expect(result.manifest).not.toBeNull();
    for (const check of samplePack().checks) {
      expect(existsSync(join(REPO_ROOT, check.ref))).toBe(true);
    }
  });

  it("rejects a manifest claiming implemented status without a passing check reference", () => {
    const withoutCheck = clone(samplePack());
    const components = withoutCheck["components"] as Array<Record<string, unknown>>;
    components[0]!["checks"] = [];
    components[0]!["contentHash"] = computeMemberContentHash(components[0]);
    withoutCheck["contentHash"] = computePackContentHash(withoutCheck);
    expect(issueCodes(withoutCheck)).toContain("PACK_IMPLEMENTED_WITHOUT_CHECK");

    const unknownCheck = clone(samplePack());
    const comps = unknownCheck["components"] as Array<Record<string, unknown>>;
    comps[0]!["checks"] = ["does.not.exist"];
    comps[0]!["contentHash"] = computeMemberContentHash(comps[0]);
    unknownCheck["contentHash"] = computePackContentHash(unknownCheck);
    expect(issueCodes(unknownCheck)).toContain("PACK_CHECK_NOT_FOUND");
  });

  it("rejects a code field, a path escape and a network reference", () => {
    const codeField = clone(samplePack());
    (codeField["components"] as Array<Record<string, unknown>>)[0]!["code"] = "process.exit(0)";
    expect(issueCodes(codeField)).toContain("PACK_CODE_FIELD_FORBIDDEN");

    const escape = clone(samplePack());
    (escape["knowledge"] as Array<Record<string, unknown>>)[0]!["ref"] = "packs/../etc/passwd";
    expect(issueCodes(escape)).toContain("PACK_PATH_ESCAPE");

    const outside = clone(samplePack());
    (outside["knowledge"] as Array<Record<string, unknown>>)[0]!["ref"] = "other/dir/note.md";
    expect(issueCodes(outside)).toContain("PACK_PATH_ESCAPE");

    const network = clone(samplePack());
    (network["knowledge"] as Array<Record<string, unknown>>)[0]!["ref"] =
      "https://evil.example/note.md";
    expect(issueCodes(network)).toContain("PACK_NETWORK_REFERENCE_FORBIDDEN");
  });

  it("rejects an `external` member without a gateway reference or a cost class", () => {
    expect(issueCodes(externalPack(false, true))).toContain("PACK_INVALID_MEMBER");
    const noGateway = validatePackManifest(externalPack(false, true)).issues;
    expect(noGateway.some((issue) => /gateway/i.test(issue.message))).toBe(true);

    const noCost = validatePackManifest(externalPack(true, false)).issues;
    expect(noCost.some((issue) => /cost class/i.test(issue.message))).toBe(true);

    expect(validatePackManifest(externalPack(true, true)).valid).toBe(true);
  });

  it("refuses a non-empty tools list (the frozen 9-tool surface)", () => {
    const withTool = clone(samplePack());
    withTool["tools"] = [{ name: "install_pack", version: "1" }];
    expect(issueCodes(withTool)).toContain("PACK_TOOL_SURFACE_FORBIDDEN");
  });

  it("refuses a component whose hostBinding is not a repository-owned component", () => {
    const bad = clone(samplePack());
    const comps = bad["components"] as Array<Record<string, unknown>>;
    comps[0]!["hostBinding"] = "evil.unknown";
    comps[0]!["contentHash"] = computeMemberContentHash(comps[0]);
    bad["contentHash"] = computePackContentHash(bad);
    expect(issueCodes(bad)).toContain("PACK_COMPONENT_NOT_REGISTERED");
  });

  it("detects a member content-hash change and a manifest content-hash change", () => {
    const memberTamper = clone(samplePack());
    const comps = memberTamper["components"] as Array<Record<string, unknown>>;
    comps[0]!["version"] = "2"; // contentHash left stale
    expect(issueCodes(memberTamper)).toContain("PACK_MEMBER_HASH_MISMATCH");

    const manifestTamper = clone(samplePack());
    (manifestTamper["licence"] as Record<string, unknown>)["attribution"] = "changed";
    expect(issueCodes(manifestTamper)).toContain("PACK_CONTENT_HASH_MISMATCH");
  });

  it("fails closed with an empty manifest on any issue", () => {
    const result = validatePackManifest({ nonsense: true });
    expect(result.valid).toBe(false);
    expect(result.manifest).toBeNull();
    expect(() => assertPackManifest({ nonsense: true })).toThrow(CapabilityPackError);
  });
});

describe("FP36 §10/§11 — install, selection gate and Core-intact uninstall", () => {
  it("installs a valid pack and exposes only implemented capabilities", () => {
    const host = createCapabilityPackHost();
    const receipt = host.installPack(samplePack());

    expect(receipt.packId).toBe("sample-pack-v1");
    expect([...receipt.installedEntryIds].sort()).toEqual(["content.chart", "content.code"]);
    expect([...receipt.notExposedEntryIds]).toEqual(["content.terminal"]);
    expect([...receipt.knowledgeIds]).toEqual(["intro"]);

    expect(host.registry.has("content.code")).toBe(true);
    expect(host.registry.has("content.chart")).toBe(true);
    // A `sample` capability is listed but never exposed for selection.
    expect(host.registry.has("content.terminal")).toBe(false);
    const listing = host.listCapabilities();
    const terminal = listing.find((entry) => entry.id === "content.terminal");
    expect(terminal?.implementationStatus).toBe("sample");
    expect(terminal?.selectable).toBe(false);
    expect(listing.find((entry) => entry.id === "content.code")?.selectable).toBe(true);
  });

  it("leaves an unimplemented capability unselectable (fails closed, no fallback)", () => {
    const host = createCapabilityPackHost();
    host.installPack(samplePack());
    const selected = host.registry.selectEntry({ requiresCapability: "content.terminal" });
    expect(selected.matched).toBe(false);
    expect(selected.entryId).toBeNull();
    expect(selected.diagnostics.map((d) => d.code)).toContain("TOOLHOST_SELECTION_NO_MATCH");
    // An implemented capability IS selectable.
    expect(host.registry.selectEntry({ requiresCapability: "content.code" }).entryId).toBe(
      "content.code",
    );
  });

  it("install then uninstall yields an identical registry snapshot", () => {
    const registry = createToolHostRegistry();
    registry.registerEntry(componentEntry("canvas", ["procedural-2d"]));
    const host = createCapabilityPackHost({ registry });

    const before = JSON.stringify(host.registry.list());
    host.installPack(samplePack());
    expect(host.registry.has("content.code")).toBe(true);
    host.uninstallPack("sample-pack-v1");
    const after = JSON.stringify(host.registry.list());
    expect(after).toBe(before);
    expect(host.registry.has("canvas")).toBe(true);
    expect(host.installedPackIds()).toEqual([]);

    expect(() => host.uninstallPack("sample-pack-v1")).toThrow(CapabilityPackError);
  });

  let tempDir: string;

  function openSeededStore(): ProjectStoreConnection {
    const connection = openProjectStore(join(tempDir, "store.sqlite"));
    runMigrations(connection);
    connection.db
      .prepare(
        "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
      )
      .run(PROJECT_ID, "0.1", "{}", 42);
    connection.db
      .prepare(
        "INSERT INTO project_revisions " +
          "(revision_id, project_id, parent_revision_id, snapshot_json, created_at) " +
          "VALUES (?, ?, NULL, ?, ?)",
      )
      .run(REVISION_ID, PROJECT_ID, "{}", RECORDED_AT);
    return connection;
  }

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "motion-fp36-"));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("install then uninstall leaves Core and Project byte-identical", () => {
    const connection = openSeededStore();
    try {
      const host = createCapabilityPackHost({ connection });
      const registryBefore = JSON.stringify(host.registry.list());
      const revision = getRevision(connection, REVISION_ID);
      const projectHashBefore = computeSnapshotHash(revision?.snapshot ?? {});

      host.installPack(samplePack());
      host.uninstallPack("sample-pack-v1");

      expect(JSON.stringify(host.registry.list())).toBe(registryBefore);
      const after = getRevision(connection, REVISION_ID);
      expect(after).not.toBeNull();
      expect(computeSnapshotHash(after?.snapshot ?? {})).toBe(projectHashBefore);
      expect(host.installedPackIds()).toEqual([]);
    } finally {
      connection.close();
    }
  });

  it("refuses to uninstall a pack a revision references (typed outcome, nothing removed)", () => {
    const connection = openSeededStore();
    try {
      const host = createCapabilityPackHost({ connection });
      host.installPack(samplePack());
      recordEdge(connection, {
        edgeKind: "environment",
        fromNodeKind: "renderer_toolchain",
        fromNodeId: "component:content.code@1",
        toNodeKind: "render_job",
        toNodeId: "job-1",
        revisionId: REVISION_ID,
        rendererVersion: "1",
        toolchainVersion: "node-22",
        recordedAt: RECORDED_AT,
      });

      let thrown: unknown = null;
      try {
        host.uninstallPack("sample-pack-v1");
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(CapabilityPackError);
      expect((thrown as CapabilityPackError).code).toBe("PACK_REFERENCED_BY_REVISION");

      // Nothing was removed and no Project data was deleted.
      expect(host.registry.has("content.code")).toBe(true);
      expect(host.installedPackIds()).toEqual(["sample-pack-v1"]);
      expect(getRevision(connection, REVISION_ID)).not.toBeNull();
    } finally {
      connection.close();
    }
  });

  it("refuses a pack that would bring a new producer, and enables an existing one", () => {
    const host = createCapabilityPackHost();
    let thrown: unknown = null;
    try {
      host.installPack(packWithProducer());
    } catch (error) {
      thrown = error;
    }
    expect((thrown as CapabilityPackError).code).toBe("PACK_NEW_PRODUCER_FORBIDDEN");

    const withProducer = createToolHostRegistry();
    withProducer.registerEntry(
      defineToolHostEntry({
        id: "math-producer",
        kind: "producer",
        version: "1",
        inputSchema: { fields: [{ name: "sceneHash", type: "cas-ref", required: true }] },
        caps: { maxBytes: 8_000_000, maxWallClockMs: 60_000, capabilities: ["math-derivation"] },
        effectClass: "cas-output",
        outOfProcess: true,
        deterministic: true,
      }),
    );
    const enablingHost = createCapabilityPackHost({ registry: withProducer });
    const before = JSON.stringify(enablingHost.registry.list());
    const receipt = enablingHost.installPack(packWithProducer());
    expect([...receipt.enabledProducerIds]).toEqual(["math-producer"]);
    expect([...receipt.installedEntryIds]).toEqual([]);
    enablingHost.uninstallPack("producer-pack-v1");
    expect(JSON.stringify(enablingHost.registry.list())).toBe(before);
  });

  it("refuses a second install of the same pack and a conflicting entry id", () => {
    const host = createCapabilityPackHost();
    host.installPack(samplePack());
    expect(() => host.installPack(samplePack())).toThrow(CapabilityPackError);

    const conflicting = createToolHostRegistry();
    conflicting.registerEntry(componentEntry("content.code", ["content.code"]));
    const other = createCapabilityPackHost({ registry: conflicting });
    let thrown: unknown = null;
    try {
      other.installPack(samplePack());
    } catch (error) {
      thrown = error;
    }
    expect((thrown as CapabilityPackError).code).toBe("PACK_INSTALL_CONFLICT");
  });
});

/** A minimal pre-existing component entry for the invariance test. */
function componentEntry(
  id: string,
  capabilities: readonly string[],
): ReturnType<typeof defineToolHostEntry> {
  return defineToolHostEntry({
    id,
    kind: "component",
    version: "1",
    inputSchema: { fields: [] },
    caps: { maxBytes: 4096, maxWallClockMs: 1000, capabilities },
    effectClass: "frame-pure",
    outOfProcess: false,
    deterministic: true,
    hostBinding: id,
  });
}
