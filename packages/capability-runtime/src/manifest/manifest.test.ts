// Tests for the Capability Manifest schema (N03-01-capability-manifest-schema).
//
// Maps to node doc §10 (Tests Required) and §11 (Acceptance Criteria):
//   - accept path: a valid manifest with >=1 entry passes;
//   - reject path: missing required field (e.g. `version`) is rejected with the
//     field and entry id named, not silently ignored;
//   - reject path: duplicate `id` is rejected;
//   - reject path: `kind` outside the closed enum is rejected;
//   - fail-closed: no partial load when any entry is invalid;
//   - regression: the load path creates no watcher / hot-reload side effect
//     and contains no code-execution or dynamic-import surface.

import { describe, expect, it } from "vitest";
import type { CapabilityManifest } from "./index.js";
import {
  BUILTIN_MANIFEST,
  CAPABILITY_IMPLEMENTATION_STATUSES,
  CAPABILITY_KINDS,
  admitProductionCapabilities,
  loadManifest,
  validateManifestAtStartup,
} from "./index.js";

// Test-only cast helper: the validator re-checks every field at runtime, so
// malformed inputs must be expressed as the declared type deliberately.
function asManifest(value: unknown): CapabilityManifest {
  return value as CapabilityManifest;
}

const VALID_MANIFEST = asManifest({
  schemaVersion: "0.1",
  entries: [
    {
      id: "camera.move",
      kind: "primitive",
      version: "1.0.0",
      definitionRef: "capability:primitive/camera.move",
      implementationStatus: "wired",
    },
    {
      id: "reveal.fade-in",
      kind: "pattern",
      version: "1.2.0",
      definitionRef: "capability:pattern/reveal.fade-in",
      implementationStatus: "sample",
    },
  ],
});

describe("N03-01 manifest: accept path", () => {
  it("AC1: a valid manifest with 1 primitive + 1 pattern passes with entries.length === 2", () => {
    const result = validateManifestAtStartup(VALID_MANIFEST);

    expect(result.valid).toBe(true);
    expect(result.issues).toHaveLength(0);
    expect(result.entries).toHaveLength(2);
    expect(result.entries.map((e) => e.kind)).toEqual(["primitive", "pattern"]);
  });

  it("accepts the built-in static manifest (self-check entry set)", () => {
    const result = validateManifestAtStartup(BUILTIN_MANIFEST);

    expect(result.valid).toBe(true);
    expect(result.entries).toHaveLength(2);
  });

  it("exposes exactly the closed kind enum primitive | pattern", () => {
    expect([...CAPABILITY_KINDS]).toEqual(["primitive", "pattern"]);
  });
});

describe("N03-01 manifest: reject path (missing fields)", () => {
  it("AC2: a missing `version` is rejected and the issue names the field and entry id", () => {
    const manifest = asManifest({
      schemaVersion: "0.1",
      entries: [
        {
          id: "camera.move",
          kind: "primitive",
          definitionRef: "capability:primitive/camera.move",
        },
      ],
    });

    const result = validateManifestAtStartup(manifest);

    expect(result.valid).toBe(false);
    expect(result.entries).toHaveLength(0);
    const issue = result.issues.find((i) => i.path === "entries[0].version");
    expect(issue).toBeDefined();
    expect(issue?.message).toContain("version");
    expect(issue?.message).toContain("camera.move");
  });

  it("rejects an empty-string required field (not just an absent one)", () => {
    const manifest = asManifest({
      schemaVersion: "0.1",
      entries: [
        {
          id: "camera.move",
          kind: "primitive",
          version: "1.0.0",
          definitionRef: "",
        },
      ],
    });

    const result = validateManifestAtStartup(manifest);

    expect(result.valid).toBe(false);
    expect(result.issues.some((i) => i.path === "entries[0].definitionRef")).toBe(
      true,
    );
  });

  it("rejects a non-SemVer version string", () => {
    const manifest = asManifest({
      schemaVersion: "0.1",
      entries: [
        {
          id: "camera.move",
          kind: "primitive",
          version: "latest",
          definitionRef: "capability:primitive/camera.move",
          implementationStatus: "sample",
        },
      ],
    });

    const result = validateManifestAtStartup(manifest);

    expect(result.valid).toBe(false);
    expect(result.issues.some((i) => i.path === "entries[0].version")).toBe(
      true,
    );
  });

  it("rejects a manifest missing schemaVersion", () => {
    const result = validateManifestAtStartup(
      asManifest({ entries: [] }),
    );

    expect(result.valid).toBe(false);
    expect(result.issues.some((i) => i.path === "schemaVersion")).toBe(true);
  });

  it("rejects a container whose entries is not an array", () => {
    const result = validateManifestAtStartup(
      asManifest({ schemaVersion: "0.1", entries: "camera.move" }),
    );

    expect(result.valid).toBe(false);
    expect(result.issues.some((i) => i.path === "entries")).toBe(true);
  });
});

describe("N03-01 manifest: reject path (kind enum and id uniqueness)", () => {
  it("AC3: duplicate ids are rejected and the issue names the duplicated id", () => {
    const manifest = asManifest({
      schemaVersion: "0.1",
      entries: [
        {
          id: "camera.move",
          kind: "primitive",
          version: "1.0.0",
          definitionRef: "capability:primitive/camera.move",
          implementationStatus: "sample",
        },
        {
          id: "camera.move",
          kind: "pattern",
          version: "1.0.0",
          definitionRef: "capability:pattern/camera.move",
          implementationStatus: "sample",
        },
      ],
    });

    const result = validateManifestAtStartup(manifest);

    expect(result.valid).toBe(false);
    const issue = result.issues.find((i) => i.path === "entries[1].id");
    expect(issue).toBeDefined();
    expect(issue?.message).toContain("camera.move");
  });

  it("§10: a kind outside the enum is rejected", () => {
    const manifest = asManifest({
      schemaVersion: "0.1",
      entries: [
        {
          id: "camera.move",
          kind: "recipe",
          version: "1.0.0",
          definitionRef: "capability:recipe/camera.move",
        },
      ],
    });

    const result = validateManifestAtStartup(manifest);

    expect(result.valid).toBe(false);
    expect(result.issues.some((i) => i.path === "entries[0].kind")).toBe(true);
  });
});

describe("N03-01 manifest: fail-closed (no partial load)", () => {
  it("returns no entries when one entry is invalid, even if another is valid", () => {
    const manifest = asManifest({
      schemaVersion: "0.1",
      entries: [
        {
          id: "camera.move",
          kind: "primitive",
          version: "1.0.0",
          definitionRef: "capability:primitive/camera.move",
          implementationStatus: "sample",
        },
        {
          id: "reveal.fade-in",
          kind: "pattern",
          definitionRef: "capability:pattern/reveal.fade-in",
          implementationStatus: "sample",
        },
      ],
    });

    const result = validateManifestAtStartup(manifest);

    expect(result.valid).toBe(false);
    expect(result.entries).toHaveLength(0);
    expect(result.issues.length).toBeGreaterThan(0);
  });
});

describe("N03-01 manifest: static load path and no code-execution surface", () => {
  it("loadManifest returns the same frozen build-time constant on every call (no reload)", () => {
    const first = loadManifest();
    const second = loadManifest();

    expect(first).toBe(BUILTIN_MANIFEST);
    expect(second).toBe(first);
    expect(Object.isFrozen(BUILTIN_MANIFEST)).toBe(true);
    expect(Object.isFrozen(BUILTIN_MANIFEST.entries)).toBe(true);
    expect(BUILTIN_MANIFEST.entries.every((e) => Object.isFrozen(e))).toBe(true);
  });

  it("loadManifest and validateManifestAtStartup contain no code-execution or dynamic-import surface", () => {
    const sources = [
      loadManifest.toString(),
      validateManifestAtStartup.toString(),
    ].join("\n");

    const forbidden = [
      /eval\s*\(/,
      /new\s+Function/,
      /exec\s*\(/,
      /import\s*\(/,
      /require\s*\(/,
      /watch/,
      /chokidar/,
      /readFile/,
      /readdir/,
    ];

    for (const pattern of forbidden) {
      expect(sourceMatches(sources, pattern)).toBe(false);
    }
  });

  it("AC alignment: manifest entry id/version are same-shape strings as CapabilityInvocation.capabilityId/version", () => {
    // The frozen IR entity (packages/protocol/schema/capability-invocation.schema.json)
    // requires string `capabilityId` and `version`. The manifest registration
    // side must not introduce a conflicting shape: each entry maps field-for-field
    // with no transformation.
    for (const entry of BUILTIN_MANIFEST.entries) {
      const asInvocationFields = {
        capabilityId: entry.id,
        version: entry.version,
      };
      expect(typeof asInvocationFields.capabilityId).toBe("string");
      expect(asInvocationFields.capabilityId.length).toBeGreaterThan(0);
      expect(typeof asInvocationFields.version).toBe("string");
      expect(asInvocationFields.version.length).toBeGreaterThan(0);
    }
  });
});

// ---------------------------------------------------------------------------
// FP07-capability-effect-seam: implementationStatus + production admission
// (ACR-FACTORY-FP07-001 §6 item 3; ACR-MF002-16).
// ---------------------------------------------------------------------------

describe("FP07 implementationStatus (manifest honesty)", () => {
  it("exposes exactly the closed status enum sample | wired | external", () => {
    expect([...CAPABILITY_IMPLEMENTATION_STATUSES]).toEqual(["sample", "wired", "external"]);
  });

  it("requires implementationStatus on every entry", () => {
    const manifest = asManifest({
      schemaVersion: "0.1",
      entries: [
        {
          id: "camera.move",
          kind: "primitive",
          version: "1.0.0",
          definitionRef: "capability:primitive/camera.move",
        },
      ],
    });
    const result = validateManifestAtStartup(manifest);
    expect(result.valid).toBe(false);
    const issue = result.issues.find((i) => i.path === "entries[0].implementationStatus");
    expect(issue).toBeDefined();
    expect(issue?.message).toContain("camera.move");
  });

  it("rejects a status outside the closed enum", () => {
    const manifest = asManifest({
      schemaVersion: "0.1",
      entries: [
        {
          id: "camera.move",
          kind: "primitive",
          version: "1.0.0",
          definitionRef: "capability:primitive/camera.move",
          implementationStatus: "done",
        },
      ],
    });
    const result = validateManifestAtStartup(manifest);
    expect(result.valid).toBe(false);
    expect(result.issues.some((i) => i.path === "entries[0].implementationStatus")).toBe(true);
  });

  it("marks the built-in manifest honestly (camera.move wired, reveal.fade-in sample)", () => {
    const byId = new Map(BUILTIN_MANIFEST.entries.map((e) => [e.id, e]));
    expect(byId.get("camera.move")?.implementationStatus).toBe("wired");
    expect(byId.get("reveal.fade-in")?.implementationStatus).toBe("sample");
  });
});

describe("FP07 production capability admission", () => {
  it("refuses sample capabilities when the production policy is on, naming them", () => {
    const admission = admitProductionCapabilities(BUILTIN_MANIFEST, { refuseSample: true });
    const refusedIds = admission.refused.map((r) => r.id);
    expect(refusedIds).toEqual(["reveal.fade-in"]);
    expect(admission.admitted.map((e) => e.id)).toEqual(["camera.move"]);
  });

  it("admits every family when the policy is off", () => {
    const admission = admitProductionCapabilities(BUILTIN_MANIFEST, { refuseSample: false });
    expect(admission.refused).toEqual([]);
    expect(admission.admitted.map((e) => e.id)).toEqual([
      "camera.move",
      "reveal.fade-in",
    ]);
  });
});

function sourceMatches(source: string, pattern: RegExp): boolean {
  return pattern.test(source);
}
