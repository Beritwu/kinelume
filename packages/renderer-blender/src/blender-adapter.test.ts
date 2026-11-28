// M3-01 Blender Cycles Renderer — unit suite (no Blender process launched).
//
// Covers the acceptance criteria that do not need real pixels:
//   A01 — unified RendererAdapter conformance (and no `renderVideo`),
//   A02 — CinematicCameraRig validation, deterministic evaluation and 2.5D
//         projection,
//   A03 — sandbox flags, output path lock, temp cleanup on throw and PNG/IHDR.

import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  assertRendererAdapterConformance,
  checkRendererAdapterConformance,
  type AdapterRenderParams,
  type ContentHash,
} from "@motion/core/renderer-adapter";

import { createBlenderRendererAdapter, normalizeBlenderSceneDocument } from "./blender-adapter.js";
import {
  BLENDER_SCENE_KIND,
  BLENDER_STAGE_PRESETS,
  type BlenderRenderEngine,
} from "./contracts.js";
import {
  BLENDER_SANDBOX_FLAGS,
  buildBlenderArgs,
  createBlenderRenderEngine,
  resolveBlenderBinary,
} from "./blender-engine.js";
import {
  applyCameraEasing,
  DEFAULT_SENSOR_WIDTH_MM,
  evaluateCinematicCamera,
  projectCinematicCameraTo25D,
  validateCinematicCameraRig,
  type CinematicCameraRigInput,
} from "./camera-rig.js";
import { BlenderRendererError } from "./errors.js";
import { deriveCyclesSeed } from "./hash.js";
import {
  assertNotSymlinkTarget,
  createLockedOutputDirectory,
  resolveLockedFilePath,
} from "./output-path-lock.js";
import { hasPngMagic, readPngDimensions, readPngIhdr } from "./png.js";
import { BLENDER_TEMP_PREFIX, withTempRenderDir } from "./temp-cleanup.js";
import {
  BLENDER_STAGE_PACK_SLOT_KEYS,
  BLENDER_STAGE_PACK_VERSION,
  BUILTIN_BLENDER_STAGE_PACKS,
  materializeBlenderStageRequest,
} from "./v2-stage-packs.js";

const CONFIG = { fps: 30, durationInFrames: 60, width: 320, height: 180 } as const;
const SEED = "unit-seed";

const temporaryRoots: string[] = [];

async function makeTempRoot(label: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), `motion-unit-blender-${label}-`));
  temporaryRoots.push(root);
  return root;
}

afterEach(async () => {
  while (temporaryRoots.length > 0) {
    const root = temporaryRoots.pop();
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  }
});

function rig(overrides: Partial<CinematicCameraRigInput> = {}): CinematicCameraRigInput {
  return {
    focalLengthMm: 50,
    sensorWidthMm: 36,
    trajectory: "dolly",
    easing: "ease-in-out",
    startPosition: { x: 6, y: -7, z: 3.2 },
    target: { x: 0, y: 0, z: 1 },
    travelDistance: 2,
    orbitDegrees: 45,
    dof: { enabled: false, fStop: 2.8 },
    motionBlur: { enabled: false, shutter: 0.5 },
    ...overrides,
  };
}

function sceneDocument() {
  return {
    stage: "frosted-glass-showcase" as const,
    slots: { title: "UNIT", accentColor: "#22d3ee" },
    camera: rig(),
    renderSettings: { samples: 4, useDenoising: false },
  };
}

/** A stub engine that never spawns Blender, for adapter-shape tests. */
function createStubEngine(): BlenderRenderEngine {
  return {
    async renderFrames(request) {
      return {
        frames: request.frames.map((job) => ({
          frame: job.frame,
          contentHash: `sha256:${"a".repeat(64)}` as ContentHash,
          width: request.width,
          height: request.height,
          colorType: request.document.renderSettings.transparentBackground ? 6 : 2,
          png: new Uint8Array(),
          outputPath: job.outputPath,
          diagnostics: [],
        })),
        diagnostics: [],
      };
    },
    lastCleanupReport() {
      return { removed: [], failed: [], complete: true };
    },
    async dispose() {
      /* no resources */
    },
  };
}

/** Build a minimal valid IHDR PNG header for unit checks. */
function pngHeader(width: number, height: number, colorType: number): Buffer {
  const header = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8); // IHDR length
  header.write("IHDR", 12, "ascii");
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  header.writeUInt8(8, 24); // bit depth
  header.writeUInt8(colorType, 25);
  // A zero CRC is accepted by our reader; it only parses the header fields.
  return header;
}

describe("A01 — unified RendererAdapter conformance", () => {
  it("passes the N05-01 conformance and trust gates without a renderVideo method", async () => {
    const root = await makeTempRoot("conformance");
    const adapter = createBlenderRendererAdapter({
      outputRoot: root,
      document: sceneDocument(),
      engine: createStubEngine(),
    });

    const conformance = checkRendererAdapterConformance(adapter);
    expect(conformance.ok).toBe(true);
    expect(conformance.mismatches).toEqual([]);
    expect(conformance.outputKindEnforced).toBe(true);
    expect(() => assertRendererAdapterConformance(adapter)).not.toThrow();

    expect(adapter.rendererId).toBe("blender-cycles");
    expect(adapter.rendererVersion).toBe("1.0.0");
    expect(adapter.capabilities).toEqual({ still: true, range: true, video: false });
    expect(adapter.renderVideo).toBeUndefined();
  });

  it("renders still/range through the engine seam with the right output variants", async () => {
    const root = await makeTempRoot("variants");
    const adapter = createBlenderRendererAdapter({
      outputRoot: root,
      document: sceneDocument(),
      engine: createStubEngine(),
    });
    const params: AdapterRenderParams = { config: CONFIG, seed: SEED };

    const still = await adapter.renderStill(3, params);
    expect(still.kind).toBe("still");
    expect(still.frame).toBe(3);
    expect(still.format).toBe("png");

    const range = await adapter.renderRange(0, 3, params);
    expect(range.kind).toBe("frames");
    expect(range.frames.map((entry) => entry.frame)).toEqual([0, 1, 2]);
  });

  it("rejects invalid frame bounds and clock configs with typed errors", async () => {
    const root = await makeTempRoot("bounds");
    const adapter = createBlenderRendererAdapter({
      outputRoot: root,
      document: sceneDocument(),
      engine: createStubEngine(),
    });

    await expect(adapter.renderStill(-1, { config: CONFIG, seed: SEED })).rejects.toMatchObject({
      name: "BlenderRendererError",
      code: "BLENDER_INVALID_INPUT",
    });
    await expect(adapter.renderStill(60, { config: CONFIG, seed: SEED })).rejects.toMatchObject({
      code: "BLENDER_INVALID_INPUT",
    });
    await expect(
      adapter.renderStill(0, {
        config: { fps: 0, durationInFrames: 60, width: 320, height: 180 },
        seed: SEED,
      }),
    ).rejects.toMatchObject({ code: "BLENDER_INVALID_INPUT" });
    await expect(adapter.renderRange(5, 5, { config: CONFIG, seed: SEED })).rejects.toMatchObject({
      code: "BLENDER_INVALID_INPUT",
    });
    await expect(adapter.renderRange(0, 100, { config: CONFIG, seed: SEED })).rejects.toMatchObject(
      { code: "BLENDER_INVALID_INPUT" },
    );
  });

  it("rejects an invalid stage or render settings at construction", async () => {
    const root = await makeTempRoot("invalid-document");
    expect(() =>
      createBlenderRendererAdapter({
        outputRoot: root,
        document: { ...sceneDocument(), stage: "not-a-stage" as never },
        engine: createStubEngine(),
      }),
    ).toThrowError(BlenderRendererError);
    expect(() =>
      normalizeBlenderSceneDocument({
        ...sceneDocument(),
        renderSettings: { samples: 0 },
      }),
    ).toThrowError(/samples/);
    expect(() =>
      normalizeBlenderSceneDocument({
        ...sceneDocument(),
        renderSettings: { device: "VULKAN" as never },
      }),
    ).toThrowError(/device/);
    expect(() =>
      normalizeBlenderSceneDocument({
        ...sceneDocument(),
        slots: { colors: ["not-a-color"] },
      }),
    ).toThrowError(/colour/);
  });
});

describe("A02 — CinematicCameraRig validation and determinism", () => {
  it("applies documented defaults", () => {
    const base = rig();
    const normalized = validateCinematicCameraRig({
      focalLengthMm: base.focalLengthMm,
      trajectory: base.trajectory,
      startPosition: base.startPosition,
      target: base.target,
    });
    expect(normalized.sensorWidthMm).toBe(DEFAULT_SENSOR_WIDTH_MM);
    expect(normalized.easing).toBe("ease-in-out");
    expect(normalized.dof.fStop).toBe(2.8);
    expect(normalized.travelDistance).toBe(2);
    expect(normalized.orbitDegrees).toBe(45);
  });

  it("fails closed on invalid lens, aperture and trajectory values", () => {
    const cases: Array<Partial<CinematicCameraRigInput>> = [
      { focalLengthMm: 13 },
      { focalLengthMm: 201 },
      { sensorWidthMm: 9 },
      { dof: { enabled: true, fStop: 0.5 } },
      { dof: { enabled: true, fStop: 23 } },
      { trajectory: "zoom" as never },
      { easing: "bounce" as never },
      { motionBlur: { enabled: true, shutter: 2 } },
    ];
    for (const override of cases) {
      let thrown: unknown;
      try {
        validateCinematicCameraRig({ ...rig(), ...override });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(BlenderRendererError);
      expect((thrown as BlenderRendererError).code).toBe("BLENDER_INVALID_CAMERA");
    }
  });

  it("evaluates poses deterministically in any frame order", () => {
    const camera = rig({ trajectory: "orbit", orbitDegrees: 90, dof: { enabled: true, fStop: 2 } });
    const forward = new Map(
      [0, 6, 12].map((frame) => [frame, evaluateCinematicCamera(camera, frame, 24)]),
    );
    const reversed = new Map(
      [12, 6, 0].map((frame) => [frame, evaluateCinematicCamera(camera, frame, 24)]),
    );
    for (const frame of [0, 6, 12]) {
      expect(reversed.get(frame)).toEqual(forward.get(frame));
    }
    expect(forward.get(0)).not.toEqual(forward.get(12));
  });

  it("moves the camera for each trajectory", () => {
    const frames = [0, 12];
    for (const trajectory of ["dolly", "truck", "pedestal", "crane", "orbit"] as const) {
      const a = evaluateCinematicCamera(rig({ trajectory }), frames[0] as number, 24);
      const b = evaluateCinematicCamera(rig({ trajectory }), frames[1] as number, 24);
      expect(a.position, trajectory).not.toEqual(b.position);
    }
    const staticA = evaluateCinematicCamera(rig({ trajectory: "static" }), 0, 24);
    const staticB = evaluateCinematicCamera(rig({ trajectory: "static" }), 12, 24);
    expect(staticA.position).toEqual(staticB.position);
  });

  it("rackFocus interpolates focus distance over the timeline", () => {
    const camera = rig({
      trajectory: "rackFocus",
      dof: { enabled: true, fStop: 1.8, focusDistance: 12 },
    });
    const start = evaluateCinematicCamera(camera, 0, 24);
    const end = evaluateCinematicCamera(camera, 23, 24);
    expect(start.focusDistance).not.toBe(end.focusDistance);
  });

  it("orbit keeps the distance to the target constant", () => {
    const camera = rig({ trajectory: "orbit", orbitDegrees: 120 });
    const start = evaluateCinematicCamera(camera, 0, 24);
    const mid = evaluateCinematicCamera(camera, 12, 24);
    const distance = (a: typeof start, b: typeof start): number =>
      Math.hypot(a.position.x - b.target.x, a.position.y - b.target.y, a.position.z - b.target.z);
    expect(distance(start, start)).toBeCloseTo(distance(mid, mid), 9);
  });

  it("easing curves are pure, clamped and end at 1", () => {
    for (const easing of ["linear", "ease-in-out", "out-expo", "spring-smooth"] as const) {
      expect(applyCameraEasing(easing, 0)).toBe(0);
      expect(applyCameraEasing(easing, 1)).toBe(1);
      expect(applyCameraEasing(easing, -5)).toBe(0);
      expect(applyCameraEasing(easing, 5)).toBe(1);
      expect(applyCameraEasing(easing, 0.5)).toBe(applyCameraEasing(easing, 0.5));
    }
  });

  it("projects a pose onto a deterministic CSS 2.5D transform", () => {
    const pose = evaluateCinematicCamera(
      rig({ trajectory: "dolly", dof: { enabled: false, fStop: 2.8 } }),
      6,
      24,
    );
    const projection = projectCinematicCameraTo25D(pose, { width: 320, height: 180 });
    expect(projection).toEqual(projectCinematicCameraTo25D(pose, { width: 320, height: 180 }));
    for (const value of [
      projection.perspectivePx,
      projection.translateX,
      projection.translateY,
      projection.rotateXDeg,
      projection.rotateYDeg,
      projection.rotateZDeg,
      projection.scale,
      projection.blurPx,
    ]) {
      expect(Number.isFinite(value)).toBe(true);
    }
    expect(projection.perspectivePx).toBeGreaterThan(0);
    expect(projection.cssTransform).toContain("perspective(");
    expect(projection.cssTransform).toContain("translate3d(");
    expect(projection.cssFilter).toBe("none");

    const blurred = projectCinematicCameraTo25D(
      evaluateCinematicCamera(
        rig({
          trajectory: "static",
          dof: { enabled: true, fStop: 1.4, focusDistance: 2 },
        }),
        0,
        24,
      ),
      { width: 320, height: 180 },
    );
    expect(blurred.blurPx).toBeGreaterThan(0);
    expect(blurred.cssFilter).toMatch(/^blur\(/);

    const other = projectCinematicCameraTo25D(
      evaluateCinematicCamera(rig({ trajectory: "orbit", orbitDegrees: 90 }), 12, 24),
      { width: 320, height: 180 },
    );
    expect(other.cssTransform).not.toBe(projection.cssTransform);
  });
});

describe("A03 — sandbox flags, path lock and temp lifecycle", () => {
  it("launches Blender with the strict sandbox flags", () => {
    expect(BLENDER_SANDBOX_FLAGS).toEqual([
      "--background",
      "--factory-startup",
      "--disable-autoexec",
      "--python-exit-code",
      "1",
    ]);
    expect(buildBlenderArgs("/bridge.py", "/job.json")).toEqual([
      "--background",
      "--factory-startup",
      "--disable-autoexec",
      "--python-exit-code",
      "1",
      "--python",
      "/bridge.py",
      "--",
      "/job.json",
    ]);
  });

  it("resolves an explicit binary first and never returns a non-executable path", () => {
    expect(resolveBlenderBinary("/does/not/exist/blender")).not.toBe("/does/not/exist/blender");
    expect(resolveBlenderBinary(process.execPath)).toBe(process.execPath);
  });

  it("locks the output root against relative paths, traversal and symlinks", async () => {
    const parent = await makeTempRoot("lock");
    const root = join(parent, "out");
    await mkdir(root);
    const locked = createLockedOutputDirectory(root);
    expect(locked.root).toBe(realpathOf(root));

    expect(() => createLockedOutputDirectory("relative/out")).toThrowError(BlenderRendererError);
    expect(() => createLockedOutputDirectory(`${root}/../escape`)).toThrowError(/literal "\.\."/);
    expect(() => createLockedOutputDirectory(`${root}\0`)).toThrowError(/null byte/);
    expect(() => createLockedOutputDirectory(join(parent, "missing"))).toThrowError(
      /does not exist/,
    );

    const link = join(parent, "link-out");
    await symlink(root, link, "dir");
    expect(() => createLockedOutputDirectory(link)).toThrowError(/symbolic link/);

    for (const name of ["../escape.png", "a/b.png", "a\\b.png", "bad\0name.png", "..", ""]) {
      expect(() => resolveLockedFilePath(locked, name), JSON.stringify(name)).toThrowError(
        BlenderRendererError,
      );
    }
    expect(resolveLockedFilePath(locked, "frame-0.png")).toBe(join(locked.root, "frame-0.png"));
  });

  it("rejects a pre-existing symlink at an output file path", async () => {
    const parent = await makeTempRoot("symlink-file");
    const root = join(parent, "out");
    await mkdir(root);
    const target = join(parent, "target.png");
    await writeFile(target, "x");
    const link = join(root, "frame.png");
    await symlink(target, link);
    await expect(assertNotSymlinkTarget(link)).rejects.toMatchObject({
      code: "BLENDER_OUTPUT_PATH_REJECTED",
    });
    await expect(assertNotSymlinkTarget(join(root, "missing.png"))).resolves.toBeUndefined();
  });

  it("always removes the temp render directory, including when the render throws", async () => {
    let captured = "";
    await expect(
      withTempRenderDir(BLENDER_TEMP_PREFIX, async (dir) => {
        captured = dir;
        expect(dir.startsWith(join(tmpdir(), BLENDER_TEMP_PREFIX))).toBe(true);
        expect(existsSync(dir)).toBe(true);
        throw new Error("forced render failure");
      }),
    ).rejects.toThrowError("forced render failure");
    expect(captured.length).toBeGreaterThan(0);
    expect(existsSync(captured)).toBe(false);

    const value = await withTempRenderDir(BLENDER_TEMP_PREFIX, async (dir) => {
      captured = dir;
      return 42;
    });
    expect(value).toBe(42);
    expect(existsSync(captured)).toBe(false);
  });

  it("reads PNG magic and IHDR color type (6 = RGBA)", () => {
    const rgba = pngHeader(160, 90, 6);
    expect(hasPngMagic(rgba)).toBe(true);
    expect(readPngIhdr(rgba)).toEqual({ width: 160, height: 90, bitDepth: 8, colorType: 6 });
    expect(readPngDimensions(rgba)).toEqual({ width: 160, height: 90 });
    expect(readPngIhdr(pngHeader(320, 180, 2)).colorType).toBe(2);
    expect(() => readPngIhdr(Buffer.from("not a png"))).toThrowError(BlenderRendererError);
  });

  it("derives frame-stable Cycles seeds", () => {
    expect(deriveCyclesSeed(SEED, 0)).toBe(deriveCyclesSeed(SEED, 0));
    expect(deriveCyclesSeed(SEED, 0)).not.toBe(deriveCyclesSeed(SEED, 12));
    expect(deriveCyclesSeed(SEED, 12)).toBe(deriveCyclesSeed(SEED, 12));
    expect(deriveCyclesSeed("other", 12)).not.toBe(deriveCyclesSeed(SEED, 12));
    for (const frame of [0, 1, 12, 1000]) {
      const seed = deriveCyclesSeed(SEED, frame);
      expect(Number.isInteger(seed)).toBe(true);
      expect(seed).toBeGreaterThanOrEqual(0);
      expect(seed).toBeLessThan(2_147_483_647);
    }
  });
});

describe("A03 — slots.screenImagePath validation", () => {
  function documentWithScreenImagePath(screenImagePath: string) {
    return {
      ...sceneDocument(),
      slots: { ...sceneDocument().slots, screenImagePath },
    };
  }

  function expectPathRejected(candidate: string): void {
    let thrown: unknown;
    try {
      normalizeBlenderSceneDocument(documentWithScreenImagePath(candidate));
    } catch (error) {
      thrown = error;
    }
    expect(thrown, candidate).toBeInstanceOf(BlenderRendererError);
    expect((thrown as BlenderRendererError).code).toBe("BLENDER_OUTPUT_PATH_REJECTED");
  }

  it("accepts an absolute regular image file", async () => {
    const root = await makeTempRoot("screen-image-ok");
    const imagePath = join(root, "panel.png");
    await writeFile(imagePath, "not-decoded-here");
    const document = normalizeBlenderSceneDocument(documentWithScreenImagePath(imagePath));
    expect(document.slots.screenImagePath).toBe(imagePath);
  });

  it("rejects traversal, null bytes, symlinks and disallowed extensions", async () => {
    const root = await makeTempRoot("screen-image-bad");
    const imagePath = join(root, "panel.png");
    await writeFile(imagePath, "not-decoded-here");
    const link = join(root, "panel-link.png");
    await symlink(imagePath, link);
    const directory = join(root, "folder.png");
    await mkdir(directory);

    const rejected: string[] = [
      `${root}/../escape.png`,
      `${root}/bad\0name.png`,
      "relative/panel.png",
      link,
      join(root, "notes.txt"),
      join(root, "run.sh"),
      directory,
      join(root, "missing.png"),
    ];
    for (const candidate of rejected) {
      expectPathRejected(candidate);
    }
  });

  it("re-validates in the engine before launching Blender", async () => {
    const root = await makeTempRoot("screen-image-engine");
    const engine = createBlenderRenderEngine({ blenderBinary: process.execPath });
    const document = normalizeBlenderSceneDocument(sceneDocument());
    const poisoned = {
      ...document,
      slots: { ...document.slots, screenImagePath: `${root}/../escape.png` },
    };

    await expect(
      engine.renderFrames({
        document: poisoned,
        width: CONFIG.width,
        height: CONFIG.height,
        fps: CONFIG.fps,
        durationInFrames: CONFIG.durationInFrames,
        frames: [
          {
            frame: 0,
            seed: deriveCyclesSeed(SEED, 0),
            outputPath: join(root, "frame-0.png"),
            cameraPose: evaluateCinematicCamera(document.camera, 0, CONFIG.durationInFrames),
          },
        ],
      }),
    ).rejects.toMatchObject({ code: "BLENDER_OUTPUT_PATH_REJECTED" });
  });
});

describe("M3-02 A01 — Library V2 parameterized stage packs", () => {
  it("exports all 3 PBR packs with the full typed slot set and selection metadata", () => {
    expect(BUILTIN_BLENDER_STAGE_PACKS).toHaveLength(3);
    expect(BUILTIN_BLENDER_STAGE_PACKS.map((pack) => pack.stage).sort()).toEqual(
      [...BLENDER_STAGE_PRESETS].sort(),
    );
    expect(new Set(BUILTIN_BLENDER_STAGE_PACKS.map((pack) => pack.id)).size).toBe(3);

    for (const pack of BUILTIN_BLENDER_STAGE_PACKS) {
      expect(pack.id.startsWith("blender.")).toBe(true);
      expect(pack.version).toBe(BLENDER_STAGE_PACK_VERSION);
      expect(pack.title.length).toBeGreaterThan(0);
      expect(pack.description.length).toBeGreaterThan(0);
      expect(pack.slots.map((slot) => slot.key)).toEqual([...BLENDER_STAGE_PACK_SLOT_KEYS]);
      expect(pack.slots.find((slot) => slot.key === "cameraPreset")?.type).toBe("enum");
      expect(pack.slots.find((slot) => slot.key === "values")?.type).toBe("numberList");

      expect(pack.selectionMeta.intentSummary.length).toBeGreaterThan(0);
      expect(pack.selectionMeta.domains.length).toBeGreaterThan(0);
      expect(pack.selectionMeta.supportedAspects.length).toBeGreaterThan(0);
      expect(pack.selectionMeta.recommendedFrames.min).toBeLessThan(
        pack.selectionMeta.recommendedFrames.max,
      );
      expect(pack.selectionMeta.negativeUseCases.length).toBeGreaterThan(0);
      expect(["calm", "measured", "energetic"]).toContain(pack.selectionMeta.tempo);
    }
  });

  it("materializes every pack's defaults into a valid scene document", async () => {
    const root = await makeTempRoot("pack-defaults");
    for (const pack of BUILTIN_BLENDER_STAGE_PACKS) {
      const document = materializeBlenderStageRequest(pack.id);
      expect(document.kind).toBe(BLENDER_SCENE_KIND);
      expect(document.stage).toBe(pack.stage);
      expect(document.slots.colors).toHaveLength(2);
      expect(document.slots.title).toBe(
        pack.slots.find((slot) => slot.key === "title")?.defaultValue,
      );
      expect(document.renderSettings.samples).toBe(pack.defaultSamples);
      expect(document.camera.dof.enabled).toBe(true);
      // The materialized document is accepted verbatim by the adapter.
      expect(() =>
        createBlenderRendererAdapter({
          outputRoot: root,
          document,
          engine: createStubEngine(),
        }),
      ).not.toThrowError();
    }
  });

  it("applies typed overrides and routes camera/render slots correctly", () => {
    const document = materializeBlenderStageRequest("blender.frosted-glass-showcase", {
      title: "VM 3D",
      primaryColor: "#ffffff",
      secondaryColor: "#000000",
      accentColor: "#00ff00",
      values: [0.1, 0.2, 0.3],
      lightIntensity: 8,
      roughness: 0.2,
      metallic: 0.3,
      cameraPreset: "orbit-reveal",
      focalLengthMm: 80,
      fStop: 1.4,
      transparentBackground: false,
    });

    expect(document.slots.title).toBe("VM 3D");
    expect(document.slots.accentColor).toBe("#00ff00");
    expect(document.slots.colors).toEqual(["#ffffff", "#000000"]);
    expect(document.slots.values).toEqual([0.1, 0.2, 0.3]);
    expect(document.slots.lightIntensity).toBe(8);
    expect(document.slots.roughness).toBe(0.2);
    expect(document.slots.metallic).toBe(0.3);
    expect(document.camera.trajectory).toBe("orbit");
    expect(document.camera.focalLengthMm).toBe(80);
    expect(document.camera.dof.fStop).toBe(1.4);
    expect(document.renderSettings.transparentBackground).toBe(false);
  });

  it("rejects unknown packs and unknown slots fail-closed", () => {
    expect(() => materializeBlenderStageRequest("blender.not-a-pack")).toThrowError(
      /unknown Blender stage pack/,
    );
    expect(() => materializeBlenderStageRequest("")).toThrowError(/unknown Blender stage pack/);

    for (const pack of BUILTIN_BLENDER_STAGE_PACKS) {
      for (const unknownKey of ["screenImagePath", "camera", "stages", "unknownSlot"]) {
        expect(
          () => materializeBlenderStageRequest(pack.id, { [unknownKey]: 1 }),
          `${pack.id}.${unknownKey}`,
        ).toThrowError(/unknown slot/);
      }
    }
  });

  it("rejects invalid slot types and out-of-range values", () => {
    const packId = "blender.obsidian-metal-data-stage";
    const cases: ReadonlyArray<readonly [Record<string, unknown>, RegExp]> = [
      [{ title: 42 }, /string/],
      [{ accentColor: "red" }, /colour/],
      [{ primaryColor: "#12" }, /colour/],
      [{ values: "not-an-array" }, /array/],
      [{ values: [0.5, -1] }, /within/],
      [{ values: [] }, /between/],
      [{ lightIntensity: -1 }, /within/],
      [{ roughness: 2 }, /within/],
      [{ metallic: Number.NaN }, /finite/],
      [{ cameraPreset: "drone-flyover" }, /one of/],
      [{ focalLengthMm: 500 }, /within/],
      [{ fStop: 0.1 }, /within/],
      [{ transparentBackground: "yes" }, /boolean/],
    ];
    for (const [overrides, expected] of cases) {
      expect(
        () => materializeBlenderStageRequest(packId, overrides),
        JSON.stringify(overrides),
      ).toThrowError(expected);
    }
    expect(() => materializeBlenderStageRequest(packId, 42 as never)).toThrowError(/plain object/);
  });
});

/** Resolve symlinks the same way `createLockedOutputDirectory` does. */
function realpathOf(path: string): string {
  return realpathSync(path);
}
