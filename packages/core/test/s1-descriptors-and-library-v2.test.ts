// S1 (VM-REQ-RUNTIME-ASSET-SEPARATION-001) — unified component descriptors,
// Library V2 typed payload/strict validation, real compatibility evaluation and
// the V1 compatibility reader. Covers RA-01 and RA-03.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  CONTENT_COMPONENT_IDS,
  CONTENT_COMPONENT_PARAMETERS,
  CONTENT_COMPONENT_VERSION,
  REGISTERED_COMPONENT_IDS,
  THREE_COMPONENT_IDS,
  VCG_COMPONENT_IDS,
  VCG_COMPONENT_PARAMETERS,
  VCG_COMPONENT_VERSION,
  getComponentDescriptor,
  isAnyRegisteredComponentId,
  isRegisteredComponent,
  listComponentDescriptors,
} from "../src/frame-component/index.js";
import {
  LibraryError,
  computeLibraryPayloadDigest,
  createLocalAssetLibrary,
  decodeLibraryEnvelope,
  evaluateLibraryCompatibility,
  normalizeLibraryPackageV1,
  readLibraryPackageV1,
  validateLibraryEnvelopeV2,
  validateLibraryPayloadV2,
  type LibraryPackagePayload,
  type LibraryPayloadV2,
  type LibraryProvenance,
  type LibraryPublicationEnvelope,
  type LibraryPublicationEnvelopeV2,
  type RecipeContent,
} from "../src/library/index.js";
import {
  PACK_MANIFEST_SCHEMA_VERSION,
  computeMemberContentHash,
  computePackContentHash,
  validatePackManifest,
} from "../src/pack-manifest/index.js";

const CAS_IMAGE = `sha256:${"a".repeat(64)}`;
const CAS_FONT = `sha256:${"b".repeat(64)}`;
const CAS_AUDIO = `sha256:${"c".repeat(64)}`;
const CAS_SUBTITLE = `sha256:${"d".repeat(64)}`;

const PROVENANCE: LibraryProvenance = {
  sourceUrl: "https://example.com/video-master-assets",
  upstreamRef: "abc1234",
  license: "CC-BY-4.0",
  attribution: "Video Master Test Assets",
};

const KINETIC_PARAMS = { width: 1280, height: 720, headline: "Hello world" };
const CODE_PARAMS = {
  width: 1280,
  height: 720,
  source: "const answer = 42;",
  language: "typescript",
};

function recipePayload(): LibraryPayloadV2 {
  return {
    schemaVersion: 2,
    kind: "recipe",
    requires: {
      adapterId: "remotion",
      minAdapterBuild: "1.2.0",
      componentVersions: { "content.code": "1", "vcg.type.kinetic": "1" },
      rigFamily: "vm-humanoid-v1",
      requiredFeatures: ["vector-scene-v1"],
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
      { name: "headline", type: "string", required: true, defaultValue: "Hello world" },
      { name: "accentColor", type: "color", defaultValue: "#5566CC" },
      { name: "count", type: "number", min: 1, max: 10, defaultValue: 2 },
      { name: "variant", type: "enum", enum: ["light", "dark"], defaultValue: "dark" },
    ],
    content: {
      kind: "recipe",
      instances: [
        { instanceId: "title-a", capabilityId: "vcg.type.kinetic", params: KINETIC_PARAMS },
        { instanceId: "title-b", capabilityId: "vcg.type.kinetic", params: KINETIC_PARAMS },
        { instanceId: "code-a", capabilityId: "content.code", params: CODE_PARAMS },
      ],
      timeline: { startFrame: 0, durationInFrames: 240 },
      camera: { move: "push-in", atFrame: 0, durationInFrames: 120 },
      transition: { type: "crossfade", durationInFrames: 12 },
      sceneRef: CAS_IMAGE,
      subtitleRef: CAS_SUBTITLE,
      audioRef: CAS_AUDIO,
      bindings: [{ slot: "headline", instanceId: "title-a", parameter: "headline" }],
    },
    provenance: PROVENANCE,
    declaredScope: { kind: "global" },
  };
}

function stylePackPayload(): LibraryPayloadV2 {
  return {
    schemaVersion: 2,
    kind: "style-pack",
    requires: { adapterId: "remotion" },
    dependencies: [],
    parameters: [{ name: "brandTitle", type: "string", defaultValue: "Studio" }],
    content: {
      kind: "style-pack",
      packId: "demo-style-pack",
      palette: { primary: "#112233", accent: "#445566" },
      typography: { headingFontRef: CAS_FONT, scale: 1.2 },
      starterInstances: [
        { instanceId: "hero", capabilityId: "vcg.type.kinetic", params: KINETIC_PARAMS },
      ],
      introInstances: [{ instanceId: "intro", capabilityId: "content.code", params: CODE_PARAMS }],
      outroInstances: [
        { instanceId: "outro", capabilityId: "vcg.type.kinetic", params: KINETIC_PARAMS },
      ],
      brandSlots: [{ slot: "logo", type: "image", required: true }],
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

function v2Envelope(
  payload: LibraryPayloadV2,
  options: { readonly proofPassed?: boolean; readonly checks?: readonly string[] } = {},
): LibraryPublicationEnvelopeV2 {
  const digest = computeLibraryPayloadDigest(payload);
  return {
    pin: { id: `demo.${payload.kind}`, version: "1.0.0", digest },
    kind: payload.kind,
    title: `Demo ${payload.kind}`,
    description: "S1 test asset",
    tags: ["s1", payload.kind],
    scope: payload.declaredScope,
    provenance: payload.provenance,
    requires: payload.requires,
    payload,
    proof: {
      candidateDigest: digest,
      passed: options.proofPassed ?? true,
      checks: options.checks ?? ["schema-valid", "declared-render"],
      verifiedAt: "2026-11-28T00:00:00.000Z",
    },
  };
}

const COMPATIBLE_HOST = {
  adapters: ["remotion"],
  rigFamilies: ["vm-humanoid-v1"],
  adapterBuild: "1.4.0",
  componentVersions: { "content.code": "1", "vcg.type.kinetic": "1" },
  features: ["vector-scene-v1"],
};

function rawClone(payload: LibraryPayloadV2): Record<string, unknown> {
  return JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
}

function issuesFor(payload: unknown): {
  readonly valid: boolean;
  readonly codes: readonly string[];
  readonly paths: readonly string[];
} {
  const result = validateLibraryPayloadV2(payload);
  return {
    valid: result.valid,
    codes: result.issues.map((issue) => issue.code),
    paths: result.issues.map((issue) => issue.path),
  };
}

function v1Payload(): LibraryPackagePayload {
  return {
    schemaVersion: 1,
    capabilityId: "vcg.character.rig",
    defaultParams: { width: 1280, height: 720, action: "explain", look: "presenter-slate" },
    dependencies: [],
  };
}

function v1Envelope(proofPassed = true): LibraryPublicationEnvelope {
  const payload = v1Payload();
  const digest = computeLibraryPayloadDigest(payload);
  return {
    pin: { id: "legacy-presenter", version: "1.0.0", digest },
    kind: "character",
    title: "Legacy Presenter",
    description: "V1 presenter package",
    tags: ["legacy", "character"],
    scope: { kind: "global" },
    provenance: PROVENANCE,
    requires: { adapterId: "vcg.character.rig", rigFamily: "vm-humanoid-v1" },
    payload,
    proof: {
      candidateDigest: digest,
      passed: proofPassed,
      checks: ["legacy-boolean-proof"],
      verifiedAt: "2026-01-01T00:00:00.000Z",
    },
  };
}

function testPackManifest(hostBinding: string): Record<string, unknown> {
  const member: Record<string, unknown> = {
    kind: "component",
    id: "s1.test.component",
    version: "1",
    implementationStatus: "sample",
    checks: [],
    hostBinding,
    inputSchema: { fields: [] },
    caps: { maxBytes: 4096, maxWallClockMs: 1000, capabilities: ["s1.test"] },
    effectClass: "frame-pure",
    deterministic: true,
  };
  member["contentHash"] = computeMemberContentHash(member);
  const manifest: Record<string, unknown> = {
    schemaVersion: PACK_MANIFEST_SCHEMA_VERSION,
    packId: "s1-test-pack",
    version: "1",
    root: "packs/s1-test-pack",
    licence: { name: "MIT", attribution: "S1 test fixture" },
    tools: [],
    knowledge: [],
    assets: [],
    checks: [],
    components: [member],
    producers: [],
  };
  manifest["contentHash"] = computePackContentHash(manifest);
  return manifest;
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

describe("S1 RA-01 — unified ComponentDescriptor is derived from the real registries", () => {
  it("describes every registered content, VCG and primitive component exactly once", () => {
    const descriptors = listComponentDescriptors();
    const expectedCount =
      CONTENT_COMPONENT_IDS.length +
      VCG_COMPONENT_IDS.length +
      REGISTERED_COMPONENT_IDS.length +
      THREE_COMPONENT_IDS.length;
    expect(descriptors).toHaveLength(expectedCount);
    const ids = descriptors.map((descriptor) => descriptor.capabilityId);
    expect(new Set(ids).size).toBe(ids.length);

    for (const id of CONTENT_COMPONENT_IDS) {
      const descriptor = getComponentDescriptor(id);
      expect(descriptor).not.toBeNull();
      expect(descriptor?.kind).toBe("content");
      expect(descriptor?.componentVersion).toBe(CONTENT_COMPONENT_VERSION);
      expect(descriptor?.parameterSchema.map((parameter) => parameter.name)).toEqual(
        CONTENT_COMPONENT_PARAMETERS[id].map((parameter) => parameter.name),
      );
      expect(descriptor?.supportedAssetFormats).toEqual(["v1", "v2"]);
      expect(descriptor?.determinism.clockSource).toBe("frame");
      expect(descriptor?.determinism.pureFrameEvaluation).toBe(true);
    }

    for (const id of VCG_COMPONENT_IDS) {
      const descriptor = getComponentDescriptor(id);
      expect(descriptor).not.toBeNull();
      expect(descriptor?.kind).toBe("vcg");
      expect(descriptor?.componentVersion).toBe(VCG_COMPONENT_VERSION);
      expect(descriptor?.parameterSchema.map((parameter) => parameter.name)).toEqual(
        VCG_COMPONENT_PARAMETERS[id].map((parameter) => parameter.name),
      );
    }

    for (const id of [...REGISTERED_COMPONENT_IDS, ...THREE_COMPONENT_IDS]) {
      expect(getComponentDescriptor(id)?.kind).toBe("primitive");
    }

    for (const id of ids) {
      expect(isRegisteredComponent(id)).toBe(true);
      expect(isAnyRegisteredComponentId(id)).toBe(true);
    }
    expect(getComponentDescriptor("evil.unknown")).toBeNull();
    expect(isRegisteredComponent("evil.unknown")).toBe(false);
  });

  it("carries no executable source and exposes explicit resource/feature facts", () => {
    const serialized = JSON.stringify(listComponentDescriptors());
    expect(serialized).not.toMatch(/<script|javascript:|=>|\bfunction\s*\(/i);

    const image = getComponentDescriptor("content.image");
    expect(image?.resourceRoles).toEqual(
      expect.arrayContaining([{ role: "image", required: true, parameter: "assetHash" }]),
    );

    const kinetic = getComponentDescriptor("vcg.type.kinetic");
    expect(kinetic?.resourceRoles).toEqual(
      expect.arrayContaining([
        { role: "font", required: false, parameter: "fontAssetHash" },
        { role: "image", required: false, parameter: "logoAssetHash" },
      ]),
    );

    expect(getComponentDescriptor("vcg.vector.scene")?.supportedFeatures).toContain(
      "vector-scene-v1",
    );
    expect(getComponentDescriptor("vcg.character.rig")?.supportedFeatures).toContain(
      "character-rig-v1",
    );
    expect(getComponentDescriptor("vcg.character.rig")?.determinism.requiresSeed).toBe(true);
    expect(getComponentDescriptor("content.chart")?.defaultParams).toHaveProperty(
      "assetsLoaded",
      true,
    );
  });

  it("pack manifests can only bind to descriptors that exist (no unverified external code)", () => {
    const valid = validatePackManifest(testPackManifest("content.code"));
    expect(valid.valid).toBe(true);

    const invalid = validatePackManifest(testPackManifest("evil.unknown"));
    expect(invalid.valid).toBe(false);
    expect(invalid.issues.map((issue) => issue.code)).toContain("PACK_COMPONENT_NOT_REGISTERED");
  });
});

describe("S1 RA-03 — Library V2 typed validation and digest rules", () => {
  it("accepts valid recipe (multi-instance), style-pack and media payloads", () => {
    for (const payload of [recipePayload(), stylePackPayload(), mediaPayload()]) {
      const result = validateLibraryPayloadV2(payload);
      expect(result.issues).toEqual([]);
      expect(result.valid).toBe(true);
      const envelope = v2Envelope(payload);
      expect(validateLibraryEnvelopeV2(envelope).valid).toBe(true);
    }

    const recipe = recipePayload().content as RecipeContent;
    expect(
      recipe.instances.filter((instance) => instance.capabilityId === "vcg.type.kinetic"),
    ).toHaveLength(2);
  });

  it("computes a deterministic digest over the full immutable payload only", () => {
    const payload = recipePayload();
    const baseline = computeLibraryPayloadDigest(payload);
    expect(computeLibraryPayloadDigest(recipePayload())).toBe(baseline);

    const changedParams = rawClone(payload);
    const changedContent = changedParams["content"] as Record<string, unknown>;
    const changedInstances = changedContent["instances"] as Record<string, unknown>[];
    changedInstances[0]!["params"] = { ...KINETIC_PARAMS, headline: "Changed" };
    expect(computeLibraryPayloadDigest(changedParams)).not.toBe(baseline);

    const changedDependencies = rawClone(payload);
    changedDependencies["dependencies"] = [
      ...(changedDependencies["dependencies"] as unknown[]),
      { ref: CAS_FONT, scope: { kind: "global" }, role: "font", license: "OFL-1.1" },
    ];
    expect(computeLibraryPayloadDigest(changedDependencies)).not.toBe(baseline);

    const changedRequires = rawClone(payload);
    const requires = changedRequires["requires"] as Record<string, unknown>;
    requires["minAdapterBuild"] = "2.0.0";
    expect(computeLibraryPayloadDigest(changedRequires)).not.toBe(baseline);

    // `proof` is outside the payload, so changing it cannot change the digest.
    const envelope = v2Envelope(payload);
    const changedProof: LibraryPublicationEnvelopeV2 = {
      ...envelope,
      proof: {
        ...envelope.proof!,
        passed: false,
        checks: ["a-different-declaration"],
      },
    };
    expect(computeLibraryPayloadDigest(changedProof.payload)).toBe(baseline);
    expect(changedProof.pin.digest).toBe(baseline);
    expect(validateLibraryEnvelopeV2(changedProof).valid).toBe(true);
  });

  it("rejects unknown kinds and declared-but-not-ready kinds explicitly", () => {
    const unknown = rawClone(recipePayload());
    unknown["kind"] = "mystery";
    const unknownIssues = issuesFor(unknown);
    expect(unknownIssues.valid).toBe(false);
    expect(unknownIssues.codes).toContain("LIBRARY_UNKNOWN_KIND");
    expect(unknownIssues.paths).toContain("kind");

    const notReady = rawClone(recipePayload());
    notReady["kind"] = "character";
    (notReady["content"] as Record<string, unknown>)["kind"] = "character";
    const notReadyIssues = issuesFor(notReady);
    expect(notReadyIssues.valid).toBe(false);
    expect(notReadyIssues.codes).toContain("LIBRARY_KIND_NOT_READY");
    expect(notReadyIssues.paths).toContain("kind");
  });

  it("rejects unknown nested fields, wrong parameter types, unregistered ids and script keys", () => {
    const unknownField = rawClone(recipePayload());
    (unknownField["requires"] as Record<string, unknown>)["evilField"] = true;
    const unknownFieldIssues = issuesFor(unknownField);
    expect(unknownFieldIssues.codes).toContain("LIBRARY_UNKNOWN_FIELD");
    expect(unknownFieldIssues.paths).toContain("requires.evilField");

    const wrongType = rawClone(recipePayload());
    const content = wrongType["content"] as Record<string, unknown>;
    const instances = content["instances"] as Record<string, unknown>[];
    (instances[0]!["params"] as Record<string, unknown>)["width"] = "wide";
    const wrongTypeIssues = issuesFor(wrongType);
    expect(wrongTypeIssues.codes).toContain("LIBRARY_INVALID_PARAMETER_TYPE");
    expect(wrongTypeIssues.paths).toContain("content.instances[0].params.width");

    const unregistered = rawClone(recipePayload());
    const unregisteredContent = unregistered["content"] as Record<string, unknown>;
    const unregisteredInstances = unregisteredContent["instances"] as Record<string, unknown>[];
    unregisteredInstances[0]!["capabilityId"] = "evil.component";
    const unregisteredIssues = issuesFor(unregistered);
    expect(unregisteredIssues.codes).toContain("LIBRARY_UNREGISTERED_COMPONENT");
    expect(unregisteredIssues.paths).toContain("content.instances[0].capabilityId");

    const script = rawClone(recipePayload());
    script["metadata"] = { script: "alert(1)" };
    const scriptIssues = issuesFor(script);
    expect(scriptIssues.codes).toContain("LIBRARY_SCRIPT_STRING");
    expect(scriptIssues.paths).toContain("metadata.script");
  });

  it("mismatched envelope-vs-payload facts are refused", () => {
    const envelope = v2Envelope(recipePayload());

    // The payload is the single fact source; display mirrors are optional.
    const payloadOnly = JSON.parse(JSON.stringify(v2Envelope(mediaPayload()))) as Record<
      string,
      unknown
    >;
    delete payloadOnly["scope"];
    delete payloadOnly["provenance"];
    delete payloadOnly["requires"];
    expect(validateLibraryEnvelopeV2(payloadOnly).valid).toBe(true);

    const mismatched: LibraryPublicationEnvelopeV2 = {
      ...envelope,
      scope: { kind: "project", projectId: "proj-other" },
    };
    const result = validateLibraryEnvelopeV2(mismatched);
    expect(result.valid).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toContain("LIBRARY_MISMATCHED_FIELD");
    expect(result.issues.map((issue) => issue.path)).toContain("scope");

    const badDigest: LibraryPublicationEnvelopeV2 = {
      ...envelope,
      pin: { ...envelope.pin, digest: `sha256:${"f".repeat(64)}` },
    };
    const digestResult = validateLibraryEnvelopeV2(badDigest);
    expect(digestResult.valid).toBe(false);
    expect(digestResult.issues.map((issue) => issue.code)).toContain("LIBRARY_DIGEST_MISMATCH");
  });

  it("compares minAdapterBuild, componentVersions, rigFamily and requiredFeatures for real", () => {
    const requires = recipePayload().requires;
    expect(evaluateLibraryCompatibility(requires, COMPATIBLE_HOST)).toEqual({
      compatible: true,
      reasons: [],
    });

    const older = evaluateLibraryCompatibility(requires, {
      ...COMPATIBLE_HOST,
      adapterBuild: "1.1.9",
    });
    expect(older.compatible).toBe(false);
    expect(older.reasons.join(" ")).toMatch(/older than required minAdapterBuild/);

    const missingBuild = evaluateLibraryCompatibility(requires, {
      adapters: COMPATIBLE_HOST.adapters,
      rigFamilies: COMPATIBLE_HOST.rigFamilies,
      componentVersions: COMPATIBLE_HOST.componentVersions,
      features: COMPATIBLE_HOST.features,
    });
    expect(missingBuild.compatible).toBe(false);
    expect(missingBuild.reasons.join(" ")).toMatch(/does not declare an adapter build/);

    const wrongVersion = evaluateLibraryCompatibility(requires, {
      ...COMPATIBLE_HOST,
      componentVersions: { "content.code": "2", "vcg.type.kinetic": "1" },
    });
    expect(wrongVersion.compatible).toBe(false);
    expect(wrongVersion.reasons.join(" ")).toMatch(/requires "1"/);

    const wrongRig = evaluateLibraryCompatibility(requires, {
      ...COMPATIBLE_HOST,
      rigFamilies: ["quadruped-v9"],
    });
    expect(wrongRig.compatible).toBe(false);

    const missingFeature = evaluateLibraryCompatibility(requires, {
      ...COMPATIBLE_HOST,
      features: [],
    });
    expect(missingFeature.compatible).toBe(false);
    expect(missingFeature.reasons.join(" ")).toMatch(/required feature/);
  });

  it("store publish/install fail closed for V2 and materialize through the S2 planner", () => {
    const library = createLocalAssetLibrary(makeTempDir("vm-s1-lib-"));
    const envelope = v2Envelope(recipePayload());
    library.publishPackage(envelope);

    expect(() =>
      library.installPackage(envelope.pin, {
        ...COMPATIBLE_HOST,
        adapterBuild: "1.0.0",
      }),
    ).toThrow(LibraryError);
    expect(library.listInstalled()).toHaveLength(0);

    const installed = library.installPackage(envelope.pin, COMPATIBLE_HOST);
    expect(installed.pin).toEqual(envelope.pin);
    expect(library.listInstalled()).toHaveLength(1);

    // S2 replaced the S1 "V2 materialization is unimplemented" placeholder: the
    // same installed V2 recipe now produces a complete multi-instance plan.
    const plan = library.materializeLibraryItem({
      projectId: "proj-A",
      targetShotId: "shot-1",
      itemPin: envelope.pin,
      expectedHeadRevisionId: "rev-1",
    });
    expect(plan.kind).toBe("recipe");
    expect(plan.groupId.length).toBeGreaterThan(0);
    // 3 component instances + content.camera + content.transition.
    expect(plan.invocations).toHaveLength(5);
    expect(plan.instanceIds).toHaveLength(5);
    expect(new Set(plan.instanceIds).size).toBe(5);
    expect(plan.dependencyLock.pin).toEqual(envelope.pin);
    expect(plan.sourceBinding.pin).toEqual(envelope.pin);
  });
});

describe("S1 RA-03 / RA-23 — V1 reader keeps frozen bytes, digests and legacy proof", () => {
  it("normalizes a V1 package without mutating it or upgrading its boolean proof", () => {
    const envelope = v1Envelope(true);
    const before = JSON.stringify(envelope);

    const normalized = normalizeLibraryPackageV1(envelope);
    expect(JSON.stringify(envelope)).toBe(before);
    expect(normalized.digest).toBe(computeLibraryPayloadDigest(envelope.payload));
    expect(normalized.digest).toBe(envelope.pin.digest);
    expect(normalized.content.kind).toBe("recipe");
    if (normalized.content.kind === "recipe") {
      expect(normalized.content.instances[0]?.capabilityId).toBe("vcg.character.rig");
      expect(normalized.content.instances[0]?.params).toEqual(envelope.payload.defaultParams);
    }
    expect(normalized.verification.status).toBe("legacy-boolean");
    expect(normalized.verification.declaredPassed).toBe(true);
    expect(normalized.verification.visualQaVerified).toBe(false);
    expect(normalized.needsReview).toBe(false);
  });

  it("decodes V1 and V2 envelopes through one dispatcher", () => {
    const v1 = v1Envelope(true);
    expect(decodeLibraryEnvelope(v1)).toBe(v1);
    expect(readLibraryPackageV1(v1).digest).toBe(v1.pin.digest);

    const v2 = v2Envelope(mediaPayload());
    expect(decodeLibraryEnvelope(v2)).toBe(v2);
  });

  it("refuses a V1 envelope whose frozen digest was changed", () => {
    const tampered = v1Envelope(true);
    const bad: LibraryPublicationEnvelope = {
      ...tampered,
      pin: { ...tampered.pin, digest: `sha256:${"e".repeat(64)}` },
    };
    expect(() => readLibraryPackageV1(bad)).toThrow(LibraryError);
  });

  it("keeps the existing V1 store/materialize path working", () => {
    const library = createLocalAssetLibrary(makeTempDir("vm-s1-v1-"));
    const envelope = v1Envelope(true);
    library.publishPackage(envelope);
    const installed = library.installPackage(envelope.pin, {
      adapters: ["vcg.character.rig"],
      rigFamilies: ["vm-humanoid-v1"],
    });
    expect(installed.pin).toEqual(envelope.pin);

    const plan = library.materializeLibraryItem({
      projectId: "proj-A",
      targetShotId: "shot-1",
      itemPin: envelope.pin,
      parameters: { action: "wave" },
      expectedHeadRevisionId: "rev-1",
    });
    expect(plan.validatedPatch.capabilityId).toBe("vcg.character.rig");
    expect(plan.validatedPatch.params["action"]).toBe("wave");
  });
});
