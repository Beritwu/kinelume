// N05-07 Rendering & Export Test Harness — standard end-to-end fixture.
//
// Source of truth:
//   - docs/construction/N05-rendering-export/N05-07-rendering-export-test-harness.md
//     §6.1 (build one fixed test Project + Shot + Capability invocation sequence)
//     and §11 (the fixture feeds the end-to-end chain).
//
// The fixture is arranged ONLY through sanctioned surfaces: the N02-06 Project
// Command API is the single write channel for canonical Project state
// (ARCHITECTURE.md §2.1 AI-02), and the Capability invocation is resolved
// through the N03-04 capability-resolution surface before it is persisted. No
// canonical table is written directly.
import {
  createProjectCommandApi,
  type ProjectEntity,
  type ShotEntity,
} from "@motion/core";
import { registerBuiltinPrimitives } from "@motion/capability-runtime";
import {
  resolveCapabilityInvocation,
  type CapabilityInvocation,
  type ResolutionResult,
} from "@motion/capability-runtime/resolution";
import type { ProjectStoreConnection } from "@motion/project-store";

import {
  N05_E2E_ASSET_HASH,
  N05_E2E_COMPOSITION,
  N05_E2E_PROJECT_ID,
  N05_E2E_SEED,
  bindingRendererIdForAssetForm,
  documentKindForAssetForm,
  type N05E2EAssetForm,
} from "./config.js";

/** The capability family the fixture invokes (a registered N03-02 primitive). */
export const N05_E2E_CAPABILITY_ID = "camera.move";
export const N05_E2E_CAPABILITY_VERSION = "1.0.0";

// N03-02 registers its built-in Primitive family set explicitly (the N03-04
// resolution manifest is assembled from the LIVE registries). Registering once
// per process makes `camera.move@1.0.0` resolvable; re-registration is a
// no-op that reports already-registered issues rather than throwing.
registerBuiltinPrimitives();

/** The fixture objects a scenario produces. */
export interface N05E2EFixture {
  readonly projectId: string;
  readonly shotId: string;
  readonly assetHash: string;
  /** The exact invocation persisted on the Shot's `capability` list. */
  readonly capabilityInvocation: CapabilityInvocation;
  /** The N03-04 resolution outcome; must be `resolved`. */
  readonly capabilityResolution: ResolutionResult;
  readonly project: ProjectEntity;
  readonly shot: ShotEntity;
}

/** Options for {@link seedN05Fixture}. */
export interface SeedN05FixtureOptions {
  /** Overrides the default project id (useful for parallel-safe scenarios). */
  readonly projectId?: string;
  /** Which structured asset-form scenario the Shot backs. */
  readonly assetForm: N05E2EAssetForm;
}

/**
 * Create the standard fixture Project + Shot through the N02-06 Command API.
 *
 * The Shot carries exactly one persisted Capability invocation that was first
 * resolved through the N03-04 surface, so the end-to-end chain starts from a
 * real "Capability 调用" record rather than a hand-written edge.
 */
export async function seedN05Fixture(
  connection: ProjectStoreConnection,
  options: SeedN05FixtureOptions,
): Promise<N05E2EFixture> {
  const api = createProjectCommandApi(connection);
  const projectId = options.projectId ?? N05_E2E_PROJECT_ID;

  const project = await api.createProject({
    id: projectId,
    composition: { ...N05_E2E_COMPOSITION },
    seed: N05_E2E_SEED,
    assets: [
      {
        id: N05_E2E_ASSET_HASH,
        kind: "image",
        uri: "file:///n05-07-fixture-asset.png",
      },
    ],
  });

  const capabilityInvocation: CapabilityInvocation = {
    capabilityId: N05_E2E_CAPABILITY_ID,
    version: N05_E2E_CAPABILITY_VERSION,
    params: { direction: "push", durationInFrames: 30 },
    seed: N05_E2E_SEED,
  };
  const capabilityResolution = resolveCapabilityInvocation(capabilityInvocation);

  const shotId = `${projectId}:shot-1`;
  const shot = await api.createShot({
    projectId,
    id: shotId,
    order: 0,
    time: { startFrame: 0, durationInFrames: N05_E2E_COMPOSITION.durationInFrames },
    renderer: {
      rendererId: bindingRendererIdForAssetForm(options.assetForm),
      document: {
        kind: documentKindForAssetForm(options.assetForm),
        ref: N05_E2E_ASSET_HASH,
      },
    },
    capability: [capabilityInvocation],
    acceptance: [{ specId: "deterministic" }],
  });

  return {
    projectId,
    shotId,
    assetHash: N05_E2E_ASSET_HASH,
    capabilityInvocation,
    capabilityResolution,
    project,
    shot,
  };
}
