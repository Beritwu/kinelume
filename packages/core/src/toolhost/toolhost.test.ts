// FP35-toolhost-component-registry — registry, selection and provenance tests
// (node document §10/§11; ACR-FACTORY-FP35-001 §6).
//
// Covers the node §10 required negatives/positives: duplicate id rejected;
// undeclared schema rejected; selection deterministic across repeated runs and
// process restart; an uncovered signal returns a typed error with no fallback;
// the selection is written to CAS and is recoverable; a model-originated
// registration is refused; and the registry listing contains no renderer kind.
// Also covers the ACR approval-scope specifics: the closed effect-class set, the
// FP30 gate binding for an out-of-process entry, and the reconciliation of the
// frozen FP09 selection literals onto registered component ids.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getEdgesFrom,
  isCasHash,
  openProjectStore,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";
import { IsolationError } from "@motion/isolation";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ALL_FRAME_COMPONENT_IDS, isAnyRegisteredComponentId } from "../frame-component/index.js";
import {
  COMPOSITION_LITERAL_COMPONENT_MAP,
  TOOL_HOST_EFFECT_CLASSES,
  TOOL_HOST_ENTRY_KINDS,
  TOOL_HOST_RULE_VERSION,
  assertCompositionLiteralMapWellFormed,
  assertToolHostEntryExecutable,
  createToolHostRegistry,
  defineToolHostEntry,
  isToolHostEntry,
  readToolHostSelection,
  selectEntry,
  toolHostSelectionRecordJson,
  type ToolHostEntryDefinition,
  type ToolHostEntryKind,
} from "./index.js";

const PROJECT_ID = "proj-fp35";
const REVISION_ID = "rev-fp35";
const RECORDED_AT = "2026-01-01T00:00:00.000Z";

function componentEntry(
  id: string,
  capabilities: readonly string[],
  overrides: Partial<ToolHostEntryDefinition> = {},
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
    ...overrides,
  });
}

function producerEntry(
  id: string,
  capabilities: readonly string[],
  version = "2",
): ReturnType<typeof defineToolHostEntry> {
  return defineToolHostEntry({
    id,
    kind: "producer",
    version,
    inputSchema: { fields: [{ name: "sceneHash", type: "cas-ref", required: true }] },
    caps: { maxBytes: 1_000_000, maxWallClockMs: 60_000, capabilities },
    effectClass: "cas-output",
    outOfProcess: true,
    deterministic: true,
  });
}

function seededRegistry() {
  const registry = createToolHostRegistry();
  registry.registerEntry(componentEntry("canvas", ["procedural-2d"]));
  registry.registerEntry(componentEntry("svg", ["vector"]));
  registry.registerEntry(producerEntry("math-producer", ["math-derivation"]));
  return registry;
}

describe("FP35 §10 — reduced ToolHost registry", () => {
  it("rejects a duplicate id", () => {
    const registry = createToolHostRegistry();
    registry.registerEntry(componentEntry("canvas", ["procedural-2d"]));
    expect(() => registry.registerEntry(componentEntry("canvas", ["procedural-2d"]))).toThrowError(
      /already registered/,
    );
    try {
      registry.registerEntry(componentEntry("canvas", ["procedural-2d"]));
    } catch (error) {
      expect((error as { code?: string }).code).toBe("TOOLHOST_DUPLICATE_ENTRY");
    }
    expect(registry.list()).toHaveLength(1);
  });

  it("rejects an entry with an undeclared schema", () => {
    const undeclared = {
      id: "no-schema",
      kind: "component",
      version: "1",
      inputSchema: undefined,
      caps: { maxBytes: 1, maxWallClockMs: 1, capabilities: [] },
      effectClass: "frame-pure",
      outOfProcess: false,
      deterministic: true,
    } as unknown as ToolHostEntryDefinition;
    try {
      defineToolHostEntry(undeclared);
      throw new Error("expected defineToolHostEntry to refuse an undeclared schema");
    } catch (error) {
      expect((error as { code?: string }).code).toBe("TOOLHOST_UNDECLARED_SCHEMA");
    }
  });

  it("refuses a renderer entry kind and never lists a renderer kind", () => {
    const renderer = {
      id: "some-renderer",
      kind: "renderer",
      version: "1",
      inputSchema: { fields: [] },
      caps: { maxBytes: 1, maxWallClockMs: 1, capabilities: [] },
      effectClass: "frame-pure",
      outOfProcess: false,
      deterministic: true,
    } as unknown as ToolHostEntryDefinition;
    try {
      defineToolHostEntry(renderer);
      throw new Error("expected defineToolHostEntry to refuse a renderer kind");
    } catch (error) {
      expect((error as { code?: string }).code).toBe("TOOLHOST_ENTRY_KIND_FORBIDDEN");
    }

    expect([...TOOL_HOST_ENTRY_KINDS]).toEqual(["component", "producer"]);
    expect((TOOL_HOST_ENTRY_KINDS as readonly string[]).includes("renderer")).toBe(false);

    const registry = seededRegistry();
    for (const entry of registry.list()) {
      expect(["component", "producer"]).toContain(entry.kind);
      expect(entry.kind).not.toBe("renderer");
    }
    for (const kind of registry.kinds()) {
      expect(["component", "producer"]).toContain(kind);
    }
    expect(registry.list().length).toBeGreaterThan(0);
  });

  it("rejects a model-originated / hand-built registration payload", () => {
    const registry = createToolHostRegistry();
    const modelPayload = JSON.parse(
      JSON.stringify({
        id: "evil",
        kind: "producer",
        version: "1",
        inputSchema: { fields: [] },
        caps: { maxBytes: 1, maxWallClockMs: 1, capabilities: [] },
        effectClass: "cas-output",
        outOfProcess: true,
        deterministic: true,
      }),
    ) as unknown;
    expect(isToolHostEntry(modelPayload)).toBe(false);
    try {
      registry.registerEntry(modelPayload);
      throw new Error("expected a model-originated payload to be refused");
    } catch (error) {
      expect((error as { code?: string }).code).toBe("TOOLHOST_UNTRUSTED_REGISTRATION");
    }
    expect(registry.list()).toHaveLength(0);
  });

  it("enforces the closed effect-class set and the out-of-process flag invariant", () => {
    expect([...TOOL_HOST_EFFECT_CLASSES]).toEqual(["frame-pure", "cas-output", "gateway-call"]);
    const raw = (
      overrides: Partial<ToolHostEntryDefinition>,
    ): ToolHostEntryDefinition => ({
      id: "entry",
      kind: "component",
      version: "1",
      inputSchema: { fields: [] },
      caps: { maxBytes: 1, maxWallClockMs: 1, capabilities: [] },
      effectClass: "frame-pure",
      outOfProcess: false,
      deterministic: true,
      ...overrides,
    });

    expect(() => defineToolHostEntry(raw({ effectClass: "screen-scrape" as never }))).toThrowError(
      /closed set/,
    );
    // A component runs in the host; a producer runs out of process.
    expect(() => defineToolHostEntry(raw({ kind: "component", outOfProcess: true }))).toThrowError(
      /outOfProcess flag must be false/,
    );
    expect(() => defineToolHostEntry(raw({ kind: "producer", outOfProcess: false }))).toThrowError(
      /outOfProcess flag must be true/,
    );
  });
});

describe("FP35 §10/§11 — deterministic, registry-backed selection", () => {
  it("selects the registered component for the component form via the frozen literal mapping", () => {
    const registry = seededRegistry();
    const result = registry.selectEntry({ assetForm: "component" });
    expect(result.matched).toBe(true);
    expect(result.entryId).toBe("svg");
    expect(result.entryKind).toBe("component");
    expect(result.ruleVersion).toBe(TOOL_HOST_RULE_VERSION);
    expect(result.provenanceRef).toBeNull();
  });

  it("selects the registered canvas component for the vector / procedural-2d forms", () => {
    const registry = seededRegistry();
    expect(registry.selectEntry({ assetForm: "vector" }).entryId).toBe("canvas");
    expect(registry.selectEntry({ assetForm: "procedural-2d" }).entryId).toBe("canvas");
  });

  it("selects a registered producer by an explicit hint", () => {
    const registry = seededRegistry();
    const result = registry.selectEntry({ producer: "math-producer" });
    expect(result.matched).toBe(true);
    expect(result.entryId).toBe("math-producer");
    expect(result.entryKind).toBe("producer");
    expect(result.outOfProcess).toBe(true);
  });

  it("is deterministic across repeated runs and process restart", () => {
    const a = seededRegistry().selectEntry({ assetForm: "component" });
    const b = seededRegistry().selectEntry({ assetForm: "component" });
    expect(a).toEqual(b);
    expect(a.ruleVersion).toBe(b.ruleVersion);
    expect(a.entryId).toBe(b.entryId);

    // A rebuilt registry (simulating a process restart) yields the same result.
    const restarted = createToolHostRegistry();
    restarted.registerEntry(componentEntry("svg", ["vector"]));
    restarted.registerEntry(componentEntry("canvas", ["procedural-2d"]));
    restarted.registerEntry(producerEntry("math-producer", ["math-derivation"]));
    expect(restarted.selectEntry({ assetForm: "component" }).entryId).toBe(a.entryId);
    expect(restarted.selectEntry({ assetForm: "component" }).ruleVersion).toBe(a.ruleVersion);
  });

  it("fails closed (no fallback) on an uncovered signal", () => {
    const registry = seededRegistry();
    const noRule = registry.selectEntry({ assetForm: "3d" });
    expect(noRule.matched).toBe(false);
    expect(noRule.entryId).toBeNull();
    expect(noRule.diagnostics.map((d) => d.code)).toContain("TOOLHOST_SELECTION_NO_MATCH");

    const uncoveredProducer = registry.selectEntry({ producer: "not-registered" });
    expect(uncoveredProducer.matched).toBe(false);
    expect(uncoveredProducer.diagnostics.map((d) => d.code)).toContain(
      "TOOLHOST_SELECTION_NO_MATCH",
    );

    // A capability pack is not an entry kind in v1 (FP36), so it fails closed.
    const uncoveredPack = registry.selectEntry({ capabilityPack: "pack-v1" });
    expect(uncoveredPack.matched).toBe(false);
    expect(uncoveredPack.diagnostics.map((d) => d.code)).toContain(
      "TOOLHOST_SELECTION_NO_MATCH",
    );

    // A capability with no provider fails closed.
    expect(registry.selectEntry({ requiresCapability: "tts" }).matched).toBe(false);
  });

  it("fails closed on a tie (two providers of the same capability)", () => {
    const registry = createToolHostRegistry();
    registry.registerEntry(componentEntry("chart-a", ["chart"]));
    registry.registerEntry(componentEntry("chart-b", ["chart"]));
    const result = registry.selectEntry({ requiresCapability: "chart" });
    expect(result.matched).toBe(false);
    expect(result.diagnostics.map((d) => d.code)).toContain("TOOLHOST_SELECTION_TIE");
  });

  it("rejects a malformed signal before the rule table runs", () => {
    const registry = seededRegistry();
    const result = registry.selectEntry({ producer: "../escape" });
    expect(result.matched).toBe(false);
    expect(result.diagnostics.map((d) => d.code)).toContain("TOOLHOST_SELECTION_INVALID_SIGNAL");
  });
});

describe("FP35 §10 — selection written to CAS/provenance and recoverable", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "motion-fp35-"));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  function openSeededStore(): ProjectStoreConnection {
    const connection = openProjectStore(join(tempDir, "store.sqlite"));
    runMigrations(connection);
    connection.db
      .prepare("INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)")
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

  it("writes the selection result and rule version to CAS, recoverable by its ref", () => {
    const connection = openSeededStore();
    const casRoot = join(tempDir, "cas");
    try {
      const registry = seededRegistry();
      const result = registry.selectEntry(
        { assetForm: "component" },
        {
          persist: {
            connection,
            casRoot,
            revisionId: REVISION_ID,
            renderJobId: "job-1",
            toolchainVersion: "node-22",
            recordedAt: RECORDED_AT,
          },
        },
      );
      expect(result.matched).toBe(true);
      expect(result.provenanceRef).not.toBeNull();
      expect(isCasHash(result.provenanceRef)).toBe(true);

      const recovered = readToolHostSelection(connection, casRoot, result.provenanceRef!);
      expect(recovered.entryId).toBe("svg");
      expect(recovered.entryKind).toBe("component");
      expect(recovered.ruleVersion).toBe(TOOL_HOST_RULE_VERSION);
      expect(recovered.signals).toEqual({ assetForm: "component" });

      // The environment edge records the selected entry identity.
      const edges = getEdgesFrom(connection, "renderer_toolchain", "component:svg@1");
      expect(edges).toHaveLength(1);
      expect(edges[0]?.edgeKind).toBe("environment");
      expect(edges[0]?.toNodeId).toBe("job-1");
    } finally {
      connection.close();
    }
  });

  it("produces the same CAS ref for the same selection across a process restart", () => {
    const connection = openSeededStore();
    const casRoot = join(tempDir, "cas");
    try {
      const persist = {
        connection,
        casRoot,
        revisionId: REVISION_ID,
        renderJobId: "job-1",
        toolchainVersion: "node-22",
        recordedAt: RECORDED_AT,
      };
      const first = seededRegistry().selectEntry({ producer: "math-producer" }, { persist });
      const second = seededRegistry().selectEntry({ producer: "math-producer" }, { persist });
      expect(first.provenanceRef).toBe(second.provenanceRef);
      const recovered = readToolHostSelection(connection, casRoot, first.provenanceRef!);
      expect(recovered.outOfProcess).toBe(true);
      expect(recovered.effectClass).toBe("cas-output");
    } finally {
      connection.close();
    }
  });

  it("canonicalizes the record so key order does not change the ref", () => {
    const a = toolHostSelectionRecordJson({
      ruleVersion: "v",
      entryId: "id",
      entryKind: "component",
      entryVersion: "1",
      effectClass: "frame-pure",
      outOfProcess: false,
      signals: { assetForm: "component", requiresReactComponent: false },
    });
    const b = toolHostSelectionRecordJson({
      signals: { requiresReactComponent: false, assetForm: "component" },
      outOfProcess: false,
      effectClass: "frame-pure",
      entryVersion: "1",
      entryKind: "component",
      entryId: "id",
      ruleVersion: "v",
    });
    expect(a).toBe(b);
  });
});

describe("FP35 — FP30 gate binding and the frozen-literal reconciliation", () => {
  it("forces an out-of-process entry through the FP30 gate (no bypass)", () => {
    const producer = producerEntry("math-producer", ["math-derivation"]);
    let thrown: unknown = null;
    try {
      assertToolHostEntryExecutable(producer);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(IsolationError);
    expect((thrown as IsolationError).code).toBe("ISOLATION_REQUIRED");

    // A forged (non-minted) context is refused too.
    expect(() => assertToolHostEntryExecutable(producer, { forged: true })).toThrowError(
      IsolationError,
    );

    // An in-process component needs no isolation context.
    expect(() => assertToolHostEntryExecutable(componentEntry("svg", ["vector"]))).not.toThrow();
  });

  it("keeps the frozen FP09 literals unchanged and maps them onto registered components", () => {
    expect(Object.keys(COMPOSITION_LITERAL_COMPONENT_MAP).sort()).toEqual([
      "canvas-component",
      "react-component",
    ]);
    for (const mapped of Object.values(COMPOSITION_LITERAL_COMPONENT_MAP)) {
      expect(isAnyRegisteredComponentId(mapped)).toBe(true);
      expect((ALL_FRAME_COMPONENT_IDS as readonly string[]).includes(mapped)).toBe(true);
    }
    expect(() => assertCompositionLiteralMapWellFormed()).not.toThrow();
    expect(() =>
      assertCompositionLiteralMapWellFormed({ "react-component": "not-a-component" }),
    ).toThrowError(/registered component id/);
  });

  it("selectEntry is exposed as a standalone function too", () => {
    const registry = seededRegistry();
    const viaMethod = registry.selectEntry({ assetForm: "vector" });
    const viaFunction = selectEntry(registry, { assetForm: "vector" });
    expect(viaFunction).toEqual(viaMethod);

    const kinds: readonly ToolHostEntryKind[] = registry.kinds();
    expect(kinds).toContain("component");
  });
});
