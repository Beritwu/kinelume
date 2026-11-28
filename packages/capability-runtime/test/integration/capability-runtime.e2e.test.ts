// N03-07-capability-runtime-test-harness — end-to-end integration suite.
//
// Maps to node document §6.1 (four composed flows), §10 (Tests Required) and
// §11 (Acceptance Criteria). This suite is deliberately separate from the
// per-contract unit tests that live inside `src/**` (N03-01..06) and under
// `test/{manifest,primitives,patterns,resolution,recipes}/`; it exercises the
// six N03 submodules TOGETHER against a REAL N02-06 Project Command API.
//
// Composition flow (node §6.1):
//   1. manifest registration + startup validation,
//   2. Primitive registration (N03-02),
//   3. Pattern registration referencing that Primitive (N03-03),
//   4. resolution of a mixed primitive+pattern batch (N03-04) and its write
//      through the N02-06 Command API, asserted against the real SQLite store,
//   5. Recipe retrieval (N03-05) returning DATA (never a tool function), and
//   6. escape-hatch registration + visibility (N03-06) asserted absent from a
//      minimal mock model-visible tool table.
//
// It lives under `test/integration/` per node §7. Like the sibling
// `test/resolution/` suite it is outside the package `tsconfig` include and is
// exercised by Vitest only.

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  loadManifest,
  validateManifestAtStartup,
  type CapabilityManifest,
} from "../../src/manifest/index.js";
import {
  buildPrimitiveManifest,
  registerBuiltinPrimitives,
  resetPrimitiveRegistry,
  validatePrimitiveCall,
} from "../../src/primitives/index.js";
import {
  buildPatternManifest,
  registerBuiltinPatterns,
  resetPatternRegistry,
  validatePattern,
} from "../../src/patterns/index.js";
import {
  buildResolutionManifest,
  createCapabilityResolver,
  resolveCapabilityInvocation,
  type CapabilityInvocation,
  type CapabilityWritePort,
} from "../../src/resolution/index.js";
import {
  findRecipe,
  getRecipeByIdAndRevision,
  registerBuiltinRecipes,
  resetRecipeIndex,
} from "../../src/recipes/index.js";
import {
  listEscapeHatches,
  registerEscapeHatches,
} from "../../src/escape-hatch/index.js";
import * as recipesModule from "../../src/recipes/index.js";

import { createProjectCommandApi, type ProjectCommandApi } from "@motion/core";
import {
  createTestDbConnection,
  disposeTestDbConnection,
} from "@motion/test-support";
import type { ProjectStoreConnection } from "@motion/project-store";

const PROJECT_ID = "n03-07-project";
const SHOT_ID = "n03-07-shot-1";
const ROLLBACK_SHOT_ID = "n03-07-shot-2";
const ASSET_HASH = `sha256:${"a".repeat(64)}`;

const PRIMITIVE_ID = "camera.move";
const PATTERN_ID = "camera.push-transition";

let connection: ProjectStoreConnection;
let api: ProjectCommandApi;
let writes: { shotId: string; capability: readonly CapabilityInvocation[] }[];

/** The single write channel the resolver is allowed to use (node §6.2). */
let writePort: CapabilityWritePort;

function primitiveInvocation(
  params: Record<string, unknown>,
): CapabilityInvocation {
  return { capabilityId: PRIMITIVE_ID, version: "1.0.0", params };
}

function patternInvocation(
  params: Record<string, unknown> = {},
): CapabilityInvocation {
  return { capabilityId: PATTERN_ID, version: "1.0.0", params };
}

/**
 * A minimal mock model-visible tool table constructor.
 *
 * It enumerates the registered capability families from the resolution manifest
 * plus the single retrieval tool `find_recipe` (ARCHITECTURE.md §6 S3). It has
 * NO code path that reads the escape-hatch registry, which is exactly the
 * property this node asserts for N08-05 (escape hatches never become tools).
 */
interface ModelVisibleTool {
  readonly name: string;
  readonly kind: "capability-invocation" | "retrieval";
}

function buildModelVisibleToolTable(): readonly ModelVisibleTool[] {
  const tools: ModelVisibleTool[] = [];
  for (const entry of buildResolutionManifest().entries) {
    tools.push({ name: entry.id, kind: "capability-invocation" });
  }
  tools.push({ name: "find_recipe", kind: "retrieval" });
  return tools;
}

async function seedProjectAndShots(): Promise<void> {
  await api.createProject({
    id: PROJECT_ID,
    composition: { width: 1920, height: 1080, fps: 30, durationInFrames: 90 },
    seed: 42,
    assets: [{ id: ASSET_HASH, kind: "image", uri: "file:///asset.png" }],
  });
  for (const shotId of [SHOT_ID, ROLLBACK_SHOT_ID]) {
    await api.createShot({
      projectId: PROJECT_ID,
      id: shotId,
      order: shotId === SHOT_ID ? 0 : 1,
      time: { startFrame: 0, durationInFrames: 90 },
      renderer: {
        rendererId: "remotion",
        document: { kind: "remotion-composition", ref: ASSET_HASH },
      },
      acceptance: [{ specId: "deterministic" }],
    });
  }
}

function readPersistedCapabilityIds(shotId: string): string[] {
  const rows = connection.db
    .prepare(
      "SELECT capability_id FROM capability_invocations WHERE shot_id = ? ORDER BY id",
    )
    .all(shotId) as unknown as { capability_id: string }[];
  return rows.map((row) => row.capability_id);
}

beforeEach(() => {
  resetPrimitiveRegistry();
  resetPatternRegistry();
  resetRecipeIndex();

  connection = createTestDbConnection();
  api = createProjectCommandApi(connection);
  writes = [];
  writePort = {
    async updateShot(input) {
      writes.push({
        shotId: input.shotId,
        capability: [...input.patch.capability],
      });
      // Delegate to the REAL N02-06 command — no mock write path (node §4).
      return api.updateShot(input);
    },
  };
});

afterEach(() => {
  disposeTestDbConnection(connection);
});

describe("N03-07 §6.1/§10 — manifest → primitive → pattern end-to-end registration", () => {
  it("validates the built-in static manifest and registers one Primitive + one Pattern through it", () => {
    // Segment 1a: manifest registration + startup validation (N03-01).
    const manifestResult = validateManifestAtStartup(loadManifest());
    expect(manifestResult.valid).toBe(true);
    expect(manifestResult.entries.length).toBe(2);
    expect(manifestResult.issues).toEqual([]);

    // Segment 1b/1c: Primitive then Pattern, both routed through the manifest.
    const primitives = registerBuiltinPrimitives();
    expect(primitives.valid).toBe(true);
    expect(primitives.registered.map((d) => d.id)).toContain(PRIMITIVE_ID);

    const patterns = registerBuiltinPatterns();
    expect(patterns.valid).toBe(true);
    expect(patterns.registered.map((d) => d.id)).toContain(PATTERN_ID);

    // The resolution manifest is assembled from exactly those registered families.
    const resolutionEntries = buildResolutionManifest().entries;
    expect(resolutionEntries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: PRIMITIVE_ID, kind: "primitive" }),
        expect.objectContaining({ id: PATTERN_ID, kind: "pattern" }),
      ]),
    );
  });

  it("passes both the Primitive and the Pattern through the single deterministic validators", () => {
    registerBuiltinPrimitives();
    registerBuiltinPatterns();

    expect(
      validatePrimitiveCall(PRIMITIVE_ID, {
        direction: "push",
        durationInFrames: 48,
      }).valid,
    ).toBe(true);
    expect(
      validatePattern(PATTERN_ID, { "0.direction": "dolly" }).valid,
    ).toBe(true);
  });
});

describe("N03-07 §6.1/§10 — resolution batch written through the N02-06 Project Command API", () => {
  it("resolves a mixed primitive+pattern batch and persists it via the real Command API", async () => {
    registerBuiltinPrimitives();
    registerBuiltinPatterns();
    await seedProjectAndShots();

    const resolver = createCapabilityResolver({ writePort });
    const batch = [
      primitiveInvocation({ direction: "push", durationInFrames: 48 }),
      patternInvocation({ "0.direction": "dolly" }),
    ];

    const results = await resolver.resolveBatchSerialized(SHOT_ID, batch);

    expect(results.map((r) => r.status)).toEqual(["resolved", "resolved"]);
    expect(results[0]?.resolvedKind).toBe("primitive");
    expect(results[1]?.resolvedKind).toBe("pattern");

    // Exactly one write, through the injected N02-06 API.
    expect(writes.length).toBe(1);
    expect(writes[0]?.shotId).toBe(SHOT_ID);
    expect(writes[0]?.capability).toEqual(batch);

    // The real SQLite store actually contains both invocations, in order.
    expect(readPersistedCapabilityIds(SHOT_ID)).toEqual([
      PRIMITIVE_ID,
      PATTERN_ID,
    ]);
  });

  it("is fail-closed at the integration level: a rejected batch writes nothing", async () => {
    registerBuiltinPrimitives();
    registerBuiltinPatterns();
    await seedProjectAndShots();

    const resolver = createCapabilityResolver({ writePort });
    const batch = [
      primitiveInvocation({ direction: "push", durationInFrames: 48 }),
      primitiveInvocation({ direction: "teleport", durationInFrames: 48 }),
    ];

    const results = await resolver.resolveBatchSerialized(
      ROLLBACK_SHOT_ID,
      batch,
    );

    expect(results[0]?.status).toBe("resolved");
    expect(results[1]?.status).toBe("rejected");
    expect(results[1]?.errors?.length).toBeGreaterThan(0);

    // All-or-nothing: no write port call, no persisted capability rows.
    expect(writes.length).toBe(0);
    expect(readPersistedCapabilityIds(ROLLBACK_SHOT_ID)).toEqual([]);
  });
});

describe("N03-07 §6.1/§10 — Recipe retrieval returns data, not a tool function", () => {
  it("retrieves an indexed Recipe as pinned metadata data", () => {
    registerBuiltinPrimitives();
    registerBuiltinPatterns();
    const registered = registerBuiltinRecipes();
    expect(registered.valid).toBe(true);

    const results = findRecipe({ category: "product-reveal" });
    expect(Array.isArray(results)).toBe(true);
    expect(results.length).toBe(1);
    const entry = results[0];
    expect(entry?.id).toBe("product-hero-reveal");
    expect(entry?.revision).toBe("r1");
    expect(entry?.contentRef).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(entry?.patternId).toBe(PATTERN_ID);

    // Retrieval DATA, never a tool reference: entries are plain records.
    expect(typeof entry).toBe("object");
    expect(typeof entry).not.toBe("function");

    // Pin-only: the exact revision is retrievable; an unindexed one is not.
    expect(getRecipeByIdAndRevision("product-hero-reveal", "r1")?.id).toBe(
      "product-hero-reveal",
    );
    expect(getRecipeByIdAndRevision("product-hero-reveal", "r99")).toBeUndefined();

    // No `create_*` black-box tool set is exported (ARCHITECTURE.md §2.2 AI-08).
    const toolLikeExports = Object.keys(recipesModule).filter((key) =>
      key.startsWith("create_"),
    );
    expect(toolLikeExports).toEqual([]);
  });
});

describe("N03-07 §6.1/§10 — escape hatch exists but is default-invisible", () => {
  it("registers an app-only escape hatch and keeps it out of the model-visible tool table", () => {
    const before = listEscapeHatches().length;

    const result = registerEscapeHatches([
      { rendererId: "remotion", operation: "render", visibility: "app" },
    ]);
    expect(result.ok).toBe(true);
    expect(result.registered.length).toBe(1);

    const hatches = listEscapeHatches();
    expect(hatches.length).toBe(before + 1);
    expect(hatches.every((h) => h.visibility === "app")).toBe(true);

    // Escape-hatch identifiers never appear in the mock model-visible tool table.
    const tools = buildModelVisibleToolTable();
    const toolNames = tools.map((t) => t.name);
    for (const hatch of hatches) {
      expect(toolNames).not.toContain(`${hatch.rendererId}:${hatch.operation}`);
      expect(toolNames).not.toContain(hatch.rendererId);
    }
    expect(toolNames.some((n) => n.toLowerCase().includes("escape"))).toBe(
      false,
    );
  });

  it("§10 known-bad: a v1 DEFER renderer (blender) escape hatch is refused fail-closed", () => {
    const before = listEscapeHatches().length;

    const result = registerEscapeHatches([
      { rendererId: "blender", operation: "render", visibility: "app" },
    ]);

    expect(result.ok).toBe(false);
    expect(result.registered).toEqual([]);
    expect(
      result.rejected.some((r) =>
        r.issues.some((i) => i.path.includes("rendererId")),
      ),
    ).toBe(true);
    // Fail-closed: the registry is left unchanged.
    expect(listEscapeHatches().length).toBe(before);
  });
});

describe("N03-07 §10 — known-bad scenarios re-verified end-to-end", () => {
  it("refuses a Pattern override outside the whitelist", () => {
    registerBuiltinPrimitives();
    registerBuiltinPatterns();

    const result = resolveCapabilityInvocation(
      patternInvocation({ "0.durationInFrames": 99 }),
    );

    expect(result.status).toBe("rejected");
    expect(result.errors?.some((e) => e.path.includes("overrides"))).toBe(true);
  });

  it("refuses a manifest with a duplicate id, exposing no entries", () => {
    const duplicate: CapabilityManifest = {
      schemaVersion: "0.1",
      entries: [
        {
          id: PRIMITIVE_ID,
          kind: "primitive",
          version: "1.0.0",
          definitionRef: "capability:primitive/camera.move",
          implementationStatus: "sample",
        },
        {
          id: PRIMITIVE_ID,
          kind: "primitive",
          version: "1.0.0",
          definitionRef: "capability:primitive/camera.move",
          implementationStatus: "sample",
        },
      ],
    };

    const result = validateManifestAtStartup(duplicate);

    expect(result.valid).toBe(false);
    expect(result.entries).toEqual([]);
    expect(result.issues.length).toBeGreaterThan(0);
  });

  it("exposes the manifest-gate helpers that upstream registries route through", () => {
    registerBuiltinPrimitives();
    registerBuiltinPatterns();

    // Both registries build their manifest entries from the same N03-01 shape.
    expect(buildPrimitiveManifest([{ id: PRIMITIVE_ID, version: "1.0.0", parameters: [] }]).entries[0]?.id).toBe(
      PRIMITIVE_ID,
    );
    expect(buildPatternManifest([]).schemaVersion).toBe("0.1");
  });
});
