// M3 (P3 Local Immutable Asset Library) — AC-10, AC-11, AC-12, AC-13 tests.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  LibraryError,
  computeLibraryPayloadDigest,
  createLocalAssetLibrary,
  type LibraryPackagePayload,
  type LibraryPublicationEnvelope,
} from "../src/library/index.js";

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeEnvelope(overrides: {
  id?: string;
  version?: string;
  scope?: LibraryPublicationEnvelope["scope"];
  payload?: Partial<LibraryPackagePayload>;
  rigFamily?: string;
  adapterId?: string;
  proofPassed?: boolean;
}): LibraryPublicationEnvelope {
  const payload: LibraryPackagePayload = {
    schemaVersion: 1,
    capabilityId: "vcg.character.rig",
    defaultParams: { action: "explain", skin: "dark-2026" },
    dependencies: [],
    ...overrides.payload,
  };
  const digest = computeLibraryPayloadDigest(payload);
  return {
    pin: { id: overrides.id ?? "presenter-pack", version: overrides.version ?? "1.0.0", digest },
    kind: "character",
    title: "Presenter Pack",
    description: "Deterministic presenter character pack",
    tags: ["character", "explainer"],
    scope: overrides.scope ?? { kind: "global" },
    provenance: {
      sourceUrl: "https://github.com/Beritwu/video-master-library",
      upstreamRef: "abc1234",
      license: "MIT",
      attribution: "Video Master Team",
    },
    requires: {
      adapterId: overrides.adapterId ?? "vcg.character.rig",
      ...(overrides.rigFamily !== undefined ? { rigFamily: overrides.rigFamily } : {}),
    },
    payload,
    proof: {
      candidateDigest: digest,
      passed: overrides.proofPassed ?? true,
      checks: ["visual-qa:poster", "visual-qa:no-pops", "determinism:random-access"],
      verifiedAt: "2026-11-27T10:00:00.000Z",
    },
  };
}

describe("M3 (P3) — Local Immutable Versioned Asset Library (AC-10..13)", () => {
  it("supports multi-version id@version@digest coexistence, immutability, and Visual QA proof gates", () => {
    const lib = createLocalAssetLibrary(makeTempDir("vm-m3-lib-"));
    const v1 = makeEnvelope({ version: "1.0.0", payload: { defaultParams: { action: "wave" } } });
    const v2 = makeEnvelope({
      version: "2.0.0",
      payload: { defaultParams: { action: "explain" } },
    });

    lib.publishPackage(v1);
    lib.publishPackage(v2);

    // Same version + same digest is idempotent
    expect(lib.publishPackage(v1).pin.digest).toBe(v1.pin.digest);

    // Same version + DIFFERENT digest is refused (immutability)
    const tamperedV1 = makeEnvelope({
      version: "1.0.0",
      payload: { defaultParams: { action: "point" } },
    });
    expect(() => lib.publishPackage(tamperedV1)).toThrow(LibraryError);

    // Failed Visual QA proof is refused
    const failedQa = makeEnvelope({ version: "3.0.0", proofPassed: false });
    expect(() => lib.publishPackage(failedQa)).toThrow(LibraryError);

    // Both v1 and v2 install and coexist simultaneously (AC-10)
    const hostCompat = { adapters: ["vcg.character.rig"], rigFamilies: ["vm-humanoid-v1"] };
    lib.installPackage(v1.pin, hostCompat);
    lib.installPackage(v2.pin, hostCompat);
    expect(lib.listInstalled()).toHaveLength(2);

    // Incompatible rigFamily is rejected BEFORE activation (AC-10)
    const badRig = makeEnvelope({ version: "4.0.0", rigFamily: "unsupported-quadruped-v9" });
    lib.publishPackage(badRig);
    expect(() => lib.installPackage(badRig.pin, hostCompat)).toThrow(LibraryError);
    expect(lib.listInstalled()).toHaveLength(2);
  });

  it("enforces project scope isolation, dependency scope closure (AC-13), and pure materialization (AC-12)", () => {
    const lib = createLocalAssetLibrary(makeTempDir("vm-m3-scope-"));
    const privateItem = makeEnvelope({
      id: "brand-secret-intro",
      version: "1.0.0",
      scope: { kind: "project", projectId: "proj-A" },
    });
    lib.publishPackage(privateItem);

    // Visible to proj-A, NEVER visible to proj-B or global
    expect(lib.listCatalog({ viewerScope: { projectId: "proj-A" } })).toHaveLength(1);
    expect(lib.listCatalog({ viewerScope: { projectId: "proj-B" } })).toHaveLength(0);
    expect(lib.listCatalog({ viewerScope: {} })).toHaveLength(0);

    // Package with a private dependency cannot be promoted to global scope (AC-13)
    const leakyGlobal = makeEnvelope({
      id: "leaky-global-recipe",
      version: "1.0.0",
      scope: { kind: "global" },
      payload: {
        dependencies: [
          {
            ref: `sha256:${"1".repeat(64)}`,
            scope: { kind: "project", projectId: "proj-A" },
            role: "asset",
            license: "proprietary",
          },
        ],
      },
    });
    expect(() => lib.publishPackage(leakyGlobal)).toThrow(LibraryError);

    // Pure materialization returns validatedPatch + lock + sourceBinding (AC-12)
    const hostCompat = { adapters: ["vcg.character.rig"], rigFamilies: ["vm-humanoid-v1"] };
    lib.installPackage(privateItem.pin, hostCompat, { projectId: "proj-A" });
    const plan = lib.materializeLibraryItem({
      projectId: "proj-A",
      targetShotId: "shot-1",
      itemPin: privateItem.pin,
      parameters: { action: "point" },
      expectedHeadRevisionId: "rev-head-1",
    });
    expect(plan.validatedPatch.capabilityId).toBe("vcg.character.rig");
    expect(plan.validatedPatch.params["action"]).toBe("point");
    expect(plan.dependencyLock.pin).toEqual(privateItem.pin);
    expect(plan.sourceBinding.provenance.license).toBe("MIT");

    // Cross-project materialization is refused
    expect(() =>
      lib.materializeLibraryItem({
        projectId: "proj-B",
        targetShotId: "shot-1",
        itemPin: privateItem.pin,
        expectedHeadRevisionId: "rev-head-2",
      }),
    ).toThrow(LibraryError);
  });
});
