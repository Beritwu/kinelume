// S2 (VM-REQ-RUNTIME-ASSET-SEPARATION-001) — stable invocation-instance
// identity, versioned seed policy, instance-scoped SVG ids and the full
// multi-component Library materializer. Covers RA-04 and RA-05.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  LibraryError,
  computeLibraryPayloadDigest,
  createLocalAssetLibrary,
  type LibraryItemPin,
  type LibraryPackagePayload,
  type LibraryPayloadV2,
  type LibraryProvenance,
  type LibraryPublicationEnvelope,
  type LibraryPublicationEnvelopeV2,
  type MediaContent,
} from "../src/library/index.js";
import {
  createEffectModuleRegistry,
  deriveInstanceSeed,
  resolveCapabilityEffects,
  type CapabilityInvocationLike,
  type EffectModule,
} from "../src/capability-effect/index.js";
import {
  deriveVectorSceneNamespace,
  VECTOR_SCENE_ID_NAMESPACE_PREFIX,
  type VectorSceneData,
} from "../src/vector-scene/index.js";

const CAS_IMAGE = `sha256:${"a".repeat(64)}`;
const CAS_AUDIO = `sha256:${"c".repeat(64)}`;
const CAS_SUBTITLE = `sha256:${"d".repeat(64)}`;

const PROVENANCE: LibraryProvenance = {
  sourceUrl: "https://example.com/video-master-assets",
  upstreamRef: "s2abc1234",
  license: "CC-BY-4.0",
  attribution: "Video Master S2 Test Assets",
};

const COMPATIBLE_HOST = {
  adapters: ["remotion"],
  rigFamilies: ["vm-humanoid-v1"],
  componentVersions: {
    "vcg.character.rig": "1",
    "vcg.vector.scene": "1",
    "vcg.type.kinetic": "1",
  },
  features: ["vector-scene-v1", "character-rig-v1"],
};

const SCENE: VectorSceneData = {
  viewBoxWidth: 800,
  viewBoxHeight: 600,
  background: "#0b132b",
  backgroundBottom: "#1d4ed8",
  nodes: [{ id: "sun", kind: "circle", cx: 400, cy: 200, r: 80, fill: "#fde047" }],
};

function rigParams(action: string): Record<string, unknown> {
  return {
    width: 240,
    height: 320,
    x: 20,
    y: 40,
    zIndex: 2,
    opacity: 0.9,
    blendMode: "screen",
    action,
    look: "presenter-slate",
    accentColor: "#38bdf8",
  };
}

function sceneParams(): Record<string, unknown> {
  return { width: 1280, height: 720, zIndex: 0, scene: SCENE };
}

function kineticParams(headline: string): Record<string, unknown> {
  return { width: 1280, height: 720, headline };
}

function recipePayload(): LibraryPayloadV2 {
  return {
    schemaVersion: 2,
    kind: "recipe",
    requires: {
      adapterId: "remotion",
      componentVersions: { "vcg.character.rig": "1", "vcg.vector.scene": "1" },
      rigFamily: "vm-humanoid-v1",
      schemaVersion: 2,
    },
    dependencies: [
      {
        ref: CAS_IMAGE,
        scope: { kind: "global" },
        role: "image",
        license: "CC0-1.0",
        byteSize: 2048,
        mediaType: "image/png",
      },
    ],
    parameters: [
      { name: "accentColor", type: "color", defaultValue: "#38bdf8" },
      { name: "count", type: "number", min: 1, max: 10, defaultValue: 2 },
      { name: "headline", type: "string", defaultValue: "Studio" },
    ],
    content: {
      kind: "recipe",
      instances: [
        {
          instanceId: "rig-a",
          capabilityId: "vcg.character.rig",
          params: rigParams("wave"),
          time: { atFrame: 0, durationInFrames: 90 },
          layout: { x: 40, y: 60, zIndex: 3, opacity: 0.85, blendMode: "overlay" },
          seed: 11,
        },
        {
          instanceId: "rig-b",
          capabilityId: "vcg.character.rig",
          params: rigParams("point"),
          time: { atFrame: 10, durationInFrames: 80 },
          layout: { x: 320, y: 60, zIndex: 3 },
        },
        {
          instanceId: "scene-a",
          capabilityId: "vcg.vector.scene",
          params: sceneParams(),
          layout: { zIndex: 0 },
        },
        {
          instanceId: "scene-b",
          capabilityId: "vcg.vector.scene",
          params: sceneParams(),
          layout: { x: 100, zIndex: 1 },
        },
      ],
      timeline: { startFrame: 0, durationInFrames: 120 },
      camera: { move: "push-in", atFrame: 0, durationInFrames: 60 },
      transition: { type: "crossfade", durationInFrames: 12 },
      sceneRef: CAS_IMAGE,
      subtitleRef: CAS_SUBTITLE,
      audioRef: CAS_AUDIO,
      bindings: [{ slot: "accentColor", instanceId: "rig-a", parameter: "accentColor" }],
    },
    provenance: PROVENANCE,
    declaredScope: { kind: "global" },
  };
}

function stylePackPayload(): LibraryPayloadV2 {
  return {
    schemaVersion: 2,
    kind: "style-pack",
    requires: {
      adapterId: "remotion",
      componentVersions: { "vcg.type.kinetic": "1" },
    },
    dependencies: [],
    parameters: [{ name: "headline", type: "string", defaultValue: "Studio" }],
    content: {
      kind: "style-pack",
      packId: "s2-demo-pack",
      palette: { primary: "#112233", accent: "#445566" },
      starterInstances: [
        {
          instanceId: "hero",
          capabilityId: "vcg.type.kinetic",
          params: kineticParams("Starter"),
        },
      ],
      introInstances: [
        { instanceId: "intro", capabilityId: "vcg.type.kinetic", params: kineticParams("Intro") },
      ],
      outroInstances: [
        { instanceId: "outro", capabilityId: "vcg.type.kinetic", params: kineticParams("Outro") },
      ],
      brandSlots: [{ slot: "logo", type: "image", required: false }],
    },
    provenance: PROVENANCE,
    declaredScope: { kind: "global" },
  };
}

function mediaPayload(): LibraryPayloadV2 {
  return {
    schemaVersion: 2,
    kind: "media",
    requires: { adapterId: "remotion" },
    dependencies: [],
    parameters: [],
    content: {
      kind: "media",
      mediaKind: "image",
      assetRef: CAS_IMAGE,
      mediaType: "image/png",
      byteSize: 4096,
      width: 1920,
      height: 1080,
    },
    provenance: PROVENANCE,
    declaredScope: { kind: "global" },
  };
}

function v2Envelope(payload: LibraryPayloadV2): LibraryPublicationEnvelopeV2 {
  const digest = computeLibraryPayloadDigest(payload);
  return {
    pin: { id: `s2.${payload.kind}`, version: "1.0.0", digest },
    kind: payload.kind,
    title: `S2 ${payload.kind}`,
    description: "S2 materializer fixture",
    tags: ["s2", payload.kind],
    payload,
    proof: {
      candidateDigest: digest,
      passed: true,
      checks: ["schema-valid", "declared-render"],
      verifiedAt: "2026-11-28T00:00:00.000Z",
    },
  };
}

function v1Payload(): LibraryPackagePayload {
  return {
    schemaVersion: 1,
    capabilityId: "vcg.character.rig",
    defaultParams: { width: 240, height: 320, action: "explain", look: "presenter-slate" },
    dependencies: [],
  };
}

function v1Envelope(): LibraryPublicationEnvelope {
  const payload = v1Payload();
  const digest = computeLibraryPayloadDigest(payload);
  return {
    pin: { id: "s2.legacy-presenter", version: "1.0.0", digest },
    kind: "character",
    title: "S2 Legacy Presenter",
    description: "V1 materialization fixture",
    tags: ["legacy", "character"],
    scope: { kind: "global" },
    provenance: PROVENANCE,
    requires: { adapterId: "vcg.character.rig", rigFamily: "vm-humanoid-v1" },
    payload,
    proof: {
      candidateDigest: digest,
      passed: true,
      checks: ["legacy-boolean-proof"],
      verifiedAt: "2026-01-01T00:00:00.000Z",
    },
  };
}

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

function installV2(payload: LibraryPayloadV2): {
  readonly library: ReturnType<typeof createLocalAssetLibrary>;
  readonly pin: LibraryItemPin;
} {
  const library = createLocalAssetLibrary(makeTempDir("vm-s2-lib-"));
  const envelope = v2Envelope(payload);
  library.publishPackage(envelope);
  library.installPackage(envelope.pin, COMPATIBLE_HOST);
  return { library, pin: envelope.pin };
}

function expectLibraryError(action: () => unknown, code: string): void {
  let caught: unknown;
  try {
    action();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(LibraryError);
  expect((caught as LibraryError).code).toBe(code);
}

const SEED_MODULE: EffectModule = {
  id: "s2-recording-module",
  bindingId: "remotion",
  capabilityIds: ["vcg.character.rig", "vcg.vector.scene"],
  materialize: (effects) => ({
    inputProps: { effects: effects.map((effect) => ({ ...effect })) },
  }),
};

describe("S2 RA-04 — stable instance identity and versioned seed policy", () => {
  it("gives repeated same-capability instances unique instanceIds and a shared groupId", () => {
    const { library, pin } = installV2(recipePayload());
    const plan = library.materializeLibraryItem({
      projectId: "proj-1",
      targetShotId: "shot-1",
      itemPin: pin,
      expectedHeadRevisionId: "rev-1",
    });

    const rigs = plan.invocations.filter(
      (invocation) => invocation.capabilityId === "vcg.character.rig",
    );
    const scenes = plan.invocations.filter(
      (invocation) => invocation.capabilityId === "vcg.vector.scene",
    );
    expect(rigs).toHaveLength(2);
    expect(scenes).toHaveLength(2);
    expect(new Set(plan.instanceIds).size).toBe(plan.instanceIds.length);
    for (const invocation of plan.invocations) {
      expect(invocation.instanceId).toMatch(/^grp-/);
      expect(invocation.groupId).toBe(plan.groupId);
      expect(invocation.seedPolicy).toBe("instance-id-v1");
    }
    expect(rigs[0]!.instanceId).not.toBe(rigs[1]!.instanceId);
    expect(scenes[0]!.instanceId).not.toBe(scenes[1]!.instanceId);
  });

  it("keeps instance-id-v1 effective seeds independent of invocation order", () => {
    const projectSeed = 424242;
    const shotId = "shot-order";
    const a: CapabilityInvocationLike = {
      capabilityId: "vcg.character.rig",
      version: "1",
      instanceId: "grp-x--rig-a",
      groupId: "grp-x",
      seedPolicy: "instance-id-v1",
      params: { width: 240, height: 320, action: "wave" },
    };
    const b: CapabilityInvocationLike = {
      capabilityId: "vcg.character.rig",
      version: "1",
      instanceId: "grp-x--rig-b",
      groupId: "grp-x",
      seedPolicy: "instance-id-v1",
      params: { width: 240, height: 320, action: "point" },
    };
    const registry = createEffectModuleRegistry([SEED_MODULE]);

    const forward = resolveCapabilityEffects({
      invocations: [a, b],
      bindingId: "remotion",
      registry,
      projectSeed,
      shotId,
    });
    const reversed = resolveCapabilityEffects({
      invocations: [b, a],
      bindingId: "remotion",
      registry,
      projectSeed,
      shotId,
    });

    const seedById = (
      effects: readonly { readonly instanceId?: string; readonly effectiveSeed?: number }[],
    ): Map<string, number> =>
      new Map(
        effects
          .filter((effect) => effect.instanceId !== undefined && effect.effectiveSeed !== undefined)
          .map((effect) => [effect.instanceId!, effect.effectiveSeed!]),
      );
    const forwardSeeds = seedById(forward.effects);
    const reversedSeeds = seedById(reversed.effects);
    expect(forwardSeeds.size).toBe(2);
    expect(forwardSeeds.get("grp-x--rig-a")).toBe(reversedSeeds.get("grp-x--rig-a"));
    expect(forwardSeeds.get("grp-x--rig-b")).toBe(reversedSeeds.get("grp-x--rig-b"));
    expect(forwardSeeds.get("grp-x--rig-a")).not.toBe(forwardSeeds.get("grp-x--rig-b"));
    expect(forwardSeeds.get("grp-x--rig-a")).toBe(
      deriveInstanceSeed({ projectSeed, shotId, instanceId: "grp-x--rig-a" }),
    );
  });

  it("preserves legacy seeds and yields a deterministic compatibility id across restarts", () => {
    const registry = createEffectModuleRegistry([SEED_MODULE]);
    const legacy: CapabilityInvocationLike = {
      capabilityId: "vcg.character.rig",
      version: "1",
      params: { width: 240, height: 320, action: "wave" },
    };
    const first = resolveCapabilityEffects({
      invocations: [legacy],
      bindingId: "remotion",
      registry,
      projectSeed: 7,
      shotId: "shot-legacy",
    });
    const restarted = resolveCapabilityEffects({
      invocations: [legacy],
      bindingId: "remotion",
      registry,
      projectSeed: 7,
      shotId: "shot-legacy",
    });
    const effect = first.effects[0]!;
    expect(effect.seedPolicy).toBe("legacy-index");
    expect(effect.instanceId).toBeDefined();
    expect(effect.instanceId).toBe(restarted.effects[0]!.instanceId);
    // Legacy behaviour: no derived effective seed (the host falls back to the
    // render seed exactly as it did before S2).
    expect(effect.effectiveSeed).toBeUndefined();
    expect(effect.seed).toBeNull();

    const seeded = resolveCapabilityEffects({
      invocations: [{ ...legacy, seed: 99 }],
      bindingId: "remotion",
      registry,
    });
    expect(seeded.effects[0]!.seed).toBe(99);
    expect(seeded.effects[0]!.effectiveSeed).toBe(99);
  });

  it("scopes two vector-scene instance namespaces so internal SVG ids never collide", () => {
    const first = deriveVectorSceneNamespace({
      instanceKey: "grp-x--scene-a",
      scene: SCENE,
      x: 0,
      y: 0,
      zIndex: 0,
    });
    const second = deriveVectorSceneNamespace({
      instanceKey: "grp-x--scene-b",
      scene: SCENE,
      x: 0,
      y: 0,
      zIndex: 0,
    });
    expect(first).not.toBe(second);
    expect(`${VECTOR_SCENE_ID_NAMESPACE_PREFIX}-${first}`).not.toBe(
      `${VECTOR_SCENE_ID_NAMESPACE_PREFIX}-${second}`,
    );

    // A direct caller without an instance key gets a deterministic scene/position
    // key (identical on restart), and different positions never collide.
    const positionZero = deriveVectorSceneNamespace({ scene: SCENE, x: 0, y: 0, zIndex: 0 });
    const positionShifted = deriveVectorSceneNamespace({ scene: SCENE, x: 100, y: 0, zIndex: 0 });
    expect(deriveVectorSceneNamespace({ scene: SCENE, x: 0, y: 0, zIndex: 0 })).toBe(positionZero);
    expect(positionZero).not.toBe(positionShifted);
  });
});

describe("S2 RA-05 — complete multi-component materialization", () => {
  it("materializes a V2 recipe with all instances, layout, time, camera/transition and refs", () => {
    const { library, pin } = installV2(recipePayload());
    const plan = library.materializeLibraryItem({
      projectId: "proj-1",
      targetShotId: "shot-1",
      itemPin: pin,
      expectedHeadRevisionId: "rev-1",
      parameters: { accentColor: "#112233", count: 3, headline: "Custom" },
      mode: "append",
      hostBuild: "1.4.0",
    });

    expect(plan.kind).toBe("recipe");
    expect(plan.mode).toBe("append");
    expect(plan.groupId).toMatch(/^grp-/);
    // 4 component instances + camera.move + transition.
    expect(plan.invocations).toHaveLength(6);

    const rigA = plan.invocations.find((invocation) => invocation.instanceId?.endsWith("rig-a"))!;
    const rigB = plan.invocations.find((invocation) => invocation.instanceId?.endsWith("rig-b"))!;
    const sceneB = plan.invocations.find((invocation) =>
      invocation.instanceId?.endsWith("scene-b"),
    )!;
    // The declared binding applies to exactly one instance (no shallow subtree overwrite).
    expect(rigA.params["accentColor"]).toBe("#112233");
    expect(rigB.params["accentColor"]).toBe("#38bdf8");
    // Layout is preserved into the effective render params.
    expect(rigA.params["x"]).toBe(40);
    expect(rigA.params["y"]).toBe(60);
    expect(rigA.params["zIndex"]).toBe(3);
    expect(rigA.params["opacity"]).toBe(0.85);
    expect(rigA.params["blendMode"]).toBe("overlay");
    expect(sceneB.params["x"]).toBe(100);
    expect(sceneB.params["zIndex"]).toBe(1);
    // Time windows, explicit seeds and versions are preserved.
    expect(rigA.time).toEqual({ atFrame: 0, durationInFrames: 90 });
    expect(rigA.seed).toBe(11);
    expect(rigB.time).toEqual({ atFrame: 10, durationInFrames: 80 });
    expect(rigA.version).toBe("1");

    const camera = plan.invocations.find(
      (invocation) => invocation.capabilityId === "camera.move",
    )!;
    expect(camera.params["direction"]).toBe("push");
    expect(camera.time).toEqual({ atFrame: 0, durationInFrames: 60 });
    const transition = plan.invocations.find(
      (invocation) => invocation.capabilityId === "transition",
    )!;
    expect(transition.params["style"]).toBe("fade");
    expect(transition.params["durationInFrames"]).toBe(12);

    expect(plan.resources).toEqual({
      sceneRef: CAS_IMAGE,
      subtitleRef: CAS_SUBTITLE,
      audioRef: CAS_AUDIO,
    });
    expect(plan.dependencyLock.pin).toEqual(pin);
    expect(plan.dependencyLock.dependencies).toHaveLength(1);
    expect(plan.dependencyLock.componentVersions).toEqual({
      "vcg.character.rig": "1",
      "vcg.vector.scene": "1",
      "camera.move": "1.0.0",
      transition: "1.0.0",
    });
    expect(plan.dependencyLock.runtimeBuild).toBe("1.4.0");
    expect(plan.dependencyLock.adapterId).toBe("remotion");
    expect(plan.sourceBinding.groupId).toBe(plan.groupId);
    expect(plan.sourceBinding.parameterOverrides).toEqual({
      accentColor: "#112233",
      count: 3,
      headline: "Custom",
    });
    expect([...plan.sourceBinding.instanceIds]).toEqual([...plan.instanceIds]);
  });

  it("materializes V2 style-pack starter/intro/outro templates with slot overrides", () => {
    const { library, pin } = installV2(stylePackPayload());
    for (const template of ["starter", "intro", "outro"] as const) {
      const plan = library.materializeLibraryItem({
        projectId: "proj-1",
        targetShotId: "shot-1",
        itemPin: pin,
        expectedHeadRevisionId: "rev-1",
        template,
        parameters: { headline: `Headline-${template}` },
      });
      expect(plan.kind).toBe("style-pack");
      expect(plan.invocations).toHaveLength(1);
      expect(plan.invocations[0]!.capabilityId).toBe("vcg.type.kinetic");
      expect(plan.invocations[0]!.params["headline"]).toBe(`Headline-${template}`);
      expect(plan.invocations[0]!.instanceId).toMatch(
        new RegExp(`--${template === "starter" ? "hero" : template}$`),
      );
      expect(plan.invocations[0]!.seedPolicy).toBe("instance-id-v1");
      expect(plan.dependencyLock.componentVersions).toEqual({ "vcg.type.kinetic": "1" });
      expect(plan.sourceBinding.provenance.license).toBe("CC-BY-4.0");
    }
  });

  it("materializes V2 media into a resource binding plus an executable image invocation", () => {
    const { library, pin } = installV2(mediaPayload());
    const plan = library.materializeLibraryItem({
      projectId: "proj-1",
      targetShotId: "shot-1",
      itemPin: pin,
      expectedHeadRevisionId: "rev-1",
    });
    expect(plan.kind).toBe("media");
    expect(plan.invocations).toHaveLength(1);
    expect(plan.invocations[0]!.capabilityId).toBe("content.image");
    expect(plan.invocations[0]!.params["assetHash"]).toBe(CAS_IMAGE);
    expect(plan.invocations[0]!.params["width"]).toBe(1920);
    expect(plan.resources?.mediaRef).toBe(CAS_IMAGE);
    expect(plan.dependencyLock.pin).toEqual(pin);
    expect(plan.sourceBinding.instanceIds).toHaveLength(1);

    // Audio/video/font media are resource bindings, not visual layers.
    const audioPayload: LibraryPayloadV2 = {
      ...mediaPayload(),
      kind: "media",
      content: {
        kind: "media",
        mediaKind: "audio",
        assetRef: CAS_AUDIO,
        mediaType: "audio/wav",
        byteSize: 1024,
      } satisfies MediaContent,
    };
    const audio = installV2(audioPayload);
    const audioPlan = audio.library.materializeLibraryItem({
      projectId: "proj-1",
      targetShotId: "shot-1",
      itemPin: audio.pin,
      expectedHeadRevisionId: "rev-1",
    });
    expect(audioPlan.invocations).toHaveLength(0);
    expect(audioPlan.resources?.mediaKind).toBe("audio");
    expect(audioPlan.resources?.mediaRef).toBe(CAS_AUDIO);
    expect(audioPlan.validatedPatch.capabilityId).toBe("media.audio");
  });

  it("keeps the V1 materialization path working with the extended lock and binding", () => {
    const library = createLocalAssetLibrary(makeTempDir("vm-s2-v1-"));
    const envelope = v1Envelope();
    library.publishPackage(envelope);
    library.installPackage(envelope.pin, {
      adapters: ["vcg.character.rig"],
      rigFamilies: ["vm-humanoid-v1"],
    });
    const plan = library.materializeLibraryItem({
      projectId: "proj-1",
      targetShotId: "shot-1",
      itemPin: envelope.pin,
      parameters: { action: "point", accentColor: "#38bdf8" },
      expectedHeadRevisionId: "rev-1",
    });
    expect(plan.kind).toBe("character");
    expect(plan.invocations).toHaveLength(1);
    expect(plan.invocations[0]!.seedPolicy).toBe("instance-id-v1");
    expect(plan.invocations[0]!.groupId).toBe(plan.groupId);
    expect(plan.invocations[0]!.params["action"]).toBe("point");
    expect(plan.validatedPatch.capabilityId).toBe("vcg.character.rig");
    expect(plan.validatedPatch.params["action"]).toBe("point");
    expect(plan.dependencyLock.pin).toEqual(envelope.pin);
    expect(plan.dependencyLock.adapterId).toBe("vcg.character.rig");
    expect(plan.sourceBinding.provenance).toEqual(PROVENANCE);
    expect(plan.sourceBinding.parameterOverrides).toEqual({
      action: "point",
      accentColor: "#38bdf8",
    });
  });

  it("fail-closes on unknown, out-of-domain and script-like parameter overrides", () => {
    const { library, pin } = installV2(recipePayload());
    const base = {
      projectId: "proj-1",
      targetShotId: "shot-1",
      itemPin: pin,
      expectedHeadRevisionId: "rev-1",
    } as const;

    expectLibraryError(
      () =>
        library.materializeLibraryItem({
          ...base,
          parameters: { mystery: 1 },
        }),
      "LIBRARY_INVALID_PARAMETER_OVERRIDE",
    );
    expectLibraryError(
      () =>
        library.materializeLibraryItem({
          ...base,
          parameters: { count: 999 },
        }),
      "LIBRARY_INVALID_PARAMETER_OVERRIDE",
    );
    expectLibraryError(
      () =>
        library.materializeLibraryItem({
          ...base,
          parameters: { accentColor: "javascript:alert(1)" },
        }),
      "LIBRARY_INVALID_PARAMETER_OVERRIDE",
    );
    expectLibraryError(
      () =>
        library.materializeLibraryItem({
          ...base,
          parameters: { headline: "<script>alert(1)</script>" },
        }),
      "LIBRARY_INVALID_PARAMETER_OVERRIDE",
    );
  });

  it("fail-closes on camera.move / transition single-instance conflicts instead of overwriting", () => {
    const { library, pin } = installV2(recipePayload());
    const existing = [
      {
        capabilityId: "camera.move",
        version: "1.0.0",
        instanceId: "old--camera",
        groupId: "old-group",
        params: { direction: "pull", durationInFrames: 30 },
      },
      {
        capabilityId: "transition",
        version: "1.0.0",
        instanceId: "old--transition",
        groupId: "old-group",
        params: { style: "fade", durationInFrames: 8 },
      },
    ];
    const base = {
      projectId: "proj-1",
      targetShotId: "shot-1",
      itemPin: pin,
      expectedHeadRevisionId: "rev-1",
    } as const;

    expectLibraryError(
      () => library.materializeLibraryItem({ ...base, existingCapabilities: existing }),
      "LIBRARY_INSTANCE_CONFLICT",
    );

    // Replacing the exact group that owns the existing single-instance effects is
    // allowed: nothing is silently overwritten outside it.
    const replace = library.materializeLibraryItem({
      ...base,
      existingCapabilities: existing,
      mode: "replace-group",
      targetGroupId: "old-group",
    });
    expect(replace.mode).toBe("replace-group");
    expect(replace.targetGroupId).toBe("old-group");

    // Replacing the whole shot is also explicit.
    const replaceShot = library.materializeLibraryItem({
      ...base,
      existingCapabilities: existing,
      mode: "replace-shot",
    });
    expect(replaceShot.mode).toBe("replace-shot");
  });

  it("rejects replace-group without a target group", () => {
    const { library, pin } = installV2(recipePayload());
    expectLibraryError(
      () =>
        library.materializeLibraryItem({
          projectId: "proj-1",
          targetShotId: "shot-1",
          itemPin: pin,
          expectedHeadRevisionId: "rev-1",
          mode: "replace-group",
        }),
      "LIBRARY_INVALID_INPUT",
    );
  });
});
