// FP12-measurement-producers §10 — REAL stack proof (node doc §10 "必测").
//
// Gated by `REMOTION_E2E=1` (the same convention as the FP09/FP10/FP11 real-
// browser suites) because it bundles a real composition and launches the pinned
// restricted Chrome; it also requires `KINOCUT_BIN` (the producer reaches the
// container/frame facts only through kinocut, I-13) and fails closed if either
// is absent rather than silently passing.
//
// The real path exercised here is FP06's: a real Chrome native CDP render
// of the deliberate fixture (`resources/fp12/fixture.ts` — the per-frame content
// is a solid grey level from the `lummas` prop, so black frames, adjacent-
// identical (duplicate) frames and a luminance flash are manufactured through
// the render itself), then a real kinocut encode of the frame sequence into an
// MP4 (the same one-clip-per-frame timeline the FP06 orchestration builds). The
// producer then measures that MP4 through the FP05 exact probe + kinocut frame
// extraction only. No mock, no harness injection is counted as production proof.
//
// Asserted against the KNOWN fixture (lummas = [0,0,255,128,128,128,128,128] at
// 25 fps):
//   * frames 0-1 are black and byte-identical → black span [0,1] and a duplicate
//     span [0,1];
//   * frame 2 is a white cut → one luminance flash at frame 2;
//   * frames 3-7 are identical mid-grey → a duplicate span [3,7];
//   * the container facts equal the composition (320x240, 25/1, 8 frames);
//   * every registry check traces to a producer or an explicit n/a/unavailable
//     rationale, and a weak check never becomes a spurious pass;
//   * the per-Shot-revision intent manifest flips a check to `intentional` and a
//     new revision inherits nothing;
//   * an unreachable kinocut degrades the produced checks to `unavailable`
//     (structured), never a pass;
//   * the producer source introduces no second media tool (grep assertion).
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createStdioKinocutTransport,
  exportViaKinocut,
  type KinocutTimeline,
  type KinocutTransport,
} from "@motion/export-ffmpeg";
import {
  getShotIntentManifest,
  openProjectStore,
  putShotIntentManifest,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";
import {
  NATIVE_COMPOSITION_KIND,
  type NativeCompositionDocument,
} from "@motion/renderer-native/contracts";
import { createNativeRendererAdapter } from "@motion/renderer-native/native-adapter";
import { nativeFrameFileName } from "@motion/renderer-native/native-engine";
import type { DeliveryExpectedSpec, IntentManifest } from "@motion/verifier";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  REGISTRY_CHECK_IDS,
  assertRegistryCoverageComplete,
  evaluateArtifact,
  type MeasurementEvaluation,
} from "../src/index.js";

const enabled = process.env["REMOTION_E2E"] === "1";

const DOCUMENT_REF = `sha256:${"c".repeat(64)}` as NativeCompositionDocument["ref"];
const FPS = 25;
const WIDTH = 320;
const HEIGHT = 240;
const FRAME_COUNT = 8;
// Deliberate fixture content: two black frames, a white cut (flash), then five
// identical mid-grey frames (the duplicate span).
const LUMMAS = [0, 0, 255, 128, 128, 128, 128, 128] as const;

const EXPECTED_SPEC: DeliveryExpectedSpec = {
  width: WIDTH,
  height: HEIGHT,
  frameRate: { numerator: FPS, denominator: 1 },
  frameCount: FRAME_COUNT,
  video: { codec: "h264" },
  audio: { required: false },
  durationSeconds: FRAME_COUNT / FPS,
};

/** Fail closed if the supported kinocut build is not present (node §4/§10). */
function requireKinocutBin(): string {
  const bin = process.env["KINOCUT_BIN"]?.trim();
  if (bin === undefined || bin.length === 0) {
    throw new Error(
      "FP12 requires KINOCUT_BIN to point at the supported kinocut 1.16.1 exact-probe build " +
        "(the real stack must be present; a missing stack fails instead of passing).",
    );
  }
  if (!existsSync(bin)) {
    throw new Error(`FP12: KINOCUT_BIN ${JSON.stringify(bin)} does not exist.`);
  }
  return bin;
}

let root = "";
let artifactPath = "";
let kinocutBin = "";
let transport: KinocutTransport;
let workCounter = 0;

async function renderFixtureVideo(): Promise<string> {
  const outputRoot = join(root, "render-output");
  mkdirSync(outputRoot, { recursive: true });

  const entryPoint = fileURLToPath(new URL("../resources/fp12/fixture.ts", import.meta.url));
  const inputProps = {
    lummas: LUMMAS,
  };
  const adapter = createNativeRendererAdapter({
    outputRoot,
    document: {
      kind: NATIVE_COMPOSITION_KIND,
      ref: DOCUMENT_REF,
      entryPoint,
      inputProps,
    },
  });
  const rendered = await adapter.renderRange(0, FRAME_COUNT, {
    config: { fps: FPS, width: WIDTH, height: HEIGHT, durationInFrames: FRAME_COUNT },
    seed: 7,
  });
  expect(rendered.frames).toHaveLength(FRAME_COUNT);
  const framesDir = join(outputRoot, `frames-0-${FRAME_COUNT}`);
  const frames = [...rendered.frames]
    .sort((left, right) => left.frame - right.frame)
    .map((frame) => ({ outputPath: join(framesDir, nativeFrameFileName(frame.frame)) }));

  // The real kinocut encode: one clip per rendered frame, each one output frame
  // long (the FP06 frame-sequence timeline shape).
  const outputPath = join(root, "artifact", "fixture.mp4");
  mkdirSync(dirname(outputPath), { recursive: true });
  const kinocutTemp = join(root, "kinocut");
  mkdirSync(kinocutTemp, { recursive: true });
  const timeline: KinocutTimeline = {
    width: WIDTH,
    height: HEIGHT,
    duration: FRAME_COUNT / FPS,
    tracks: [
      {
        type: "video",
        clips: frames.map((frame) => ({
          source: frame.outputPath,
          duration: 1 / FPS,
        })),
      },
    ],
    export: { format: "mp4" },
  };
  transport = createStdioKinocutTransport({ command: kinocutBin, tempDir: kinocutTemp });
  await exportViaKinocut(
    { timeline, outputSpec: { outputPath, format: "mp4" } },
    { allowedRoots: [root], transport, tempDir: kinocutTemp },
  );
  expect(existsSync(outputPath)).toBe(true);
  return outputPath;
}

interface BaseMeasurementInput {
  readonly artifactPath: string;
  readonly allowedRoots: readonly string[];
  readonly frameRate: { readonly numerator: number; readonly denominator: number };
  readonly expectedSpec: DeliveryExpectedSpec;
  readonly workDirectory: string;
}

function measurementInput(overrides: Partial<BaseMeasurementInput> = {}): BaseMeasurementInput {
  workCounter += 1;
  return {
    artifactPath,
    allowedRoots: [root],
    frameRate: { numerator: FPS, denominator: 1 },
    expectedSpec: EXPECTED_SPEC,
    workDirectory: join(root, "measure-work", `run-${workCounter}`),
    ...overrides,
  };
}

function seedRevision(
  connection: ProjectStoreConnection,
  projectId: string,
  revisionId: string,
): void {
  connection.db
    .prepare(
      "INSERT OR IGNORE INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
    )
    .run(projectId, "0.1", "{}", 1);
  connection.db
    .prepare(
      "INSERT INTO project_revisions (revision_id, project_id, parent_revision_id, snapshot_json, created_at) " +
        "VALUES (?, ?, ?, ?, ?)",
    )
    .run(revisionId, projectId, null, "{}", "2026-01-01T00:00:00.000Z");
}

beforeAll(async () => {
  if (!enabled) return;
  kinocutBin = requireKinocutBin();
  root = mkdtempSync(join(tmpdir(), "fp12-real-producers-"));
  artifactPath = await renderFixtureVideo();
}, 900_000);

afterAll(async () => {
  if (!enabled) return;
  if (root.length > 0) {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

describe.skipIf(!enabled)(
  "FP12 producers — real FP06 artifact (Chrome native CDP + kinocut)",
  () => {
    let evaluation: MeasurementEvaluation;

    beforeAll(async () => {
      evaluation = await evaluateArtifact(measurementInput(), { transport });
    }, 300_000);

    it("container facts equal the composition and frame facts match the deliberate fixture", () => {
      expect(evaluation.facts).not.toBeNull();
      const facts = evaluation.facts;
      if (facts === null) throw new Error("facts must be present on the real path");

      expect(facts.container.width).toBe(WIDTH);
      expect(facts.container.height).toBe(HEIGHT);
      expect(facts.container.frameCount).toBe(FRAME_COUNT);
      expect(facts.container.frameRate).toEqual({ numerator: FPS, denominator: 1 });
      expect(Math.abs(facts.container.durationSeconds - FRAME_COUNT / FPS)).toBeLessThanOrEqual(
        1 / FPS + 1e-9,
      );
      expect(facts.evidenceRef.casRef).toMatch(/^sha256:[0-9a-f]{64}$/);

      const frames = facts.frames;
      expect(frames).not.toBeNull();
      if (frames === null) throw new Error("frame facts must be present on the real path");
      expect(frames.frameCount).toBe(FRAME_COUNT);
      expect(frames.lumaSeries).toHaveLength(FRAME_COUNT);

      // Two deliberate black frames → one black span [0,1].
      expect(frames.blackSpans).toEqual([{ startFrame: 0, endFrame: 1 }]);
      // The black pair and the five identical grey frames are adjacent-identical.
      expect(frames.duplicateSpans).toContainEqual({ startFrame: 0, endFrame: 1 });
      expect(frames.duplicateSpans).toContainEqual({ startFrame: 3, endFrame: 7 });
      // One deliberate white cut → exactly one flash at frame 2.
      expect(frames.flashEvents.map((event) => event.frame)).toEqual([2]);
      expect(frames.lumaSpread).toBeGreaterThan(0.5);

      process.stdout.write(
        `[FP12-E2E] ${JSON.stringify({
          artifact: artifactPath,
          container: facts.container,
          blackSpans: frames.blackSpans,
          duplicateSpans: frames.duplicateSpans,
          flashFrames: frames.flashEvents.map((event) => event.frame),
          lumaSeriesLength: frames.lumaSeries.length,
        })}\n`,
      );
    });

    it("the delivery gate passes D1-D6 on the real measured facts", () => {
      const results = evaluation.delivery?.results ?? [];
      const byId = new Map(results.map((result) => [result.checkId, result]));
      for (const id of ["D1", "D2", "D3", "D4", "D6"] as const) {
        expect(byId.get(id)?.verdict, `${id} verdict`).toBe("pass");
      }
    });

    it("every registry check traces to a producer or an explicit non-pass rationale", () => {
      assertRegistryCoverageComplete();
      expect(evaluation.coverage.map((entry) => entry.checkId)).toEqual([...REGISTRY_CHECK_IDS]);
      expect(evaluation.coverage).toHaveLength(REGISTRY_CHECK_IDS.length);

      for (const entry of evaluation.coverage) {
        if (entry.status === "produced") {
          expect(entry.producer, entry.checkId).toBeTruthy();
          expect(entry.evidenceRef, entry.checkId).toBeDefined();
          expect(entry.reason, entry.checkId).toBeUndefined();
        } else {
          expect(entry.reason, entry.checkId).toBeTruthy();
          expect(entry.producer, entry.checkId).toBeUndefined();
        }
      }

      // Weak checks report n/a (never a spurious pass); the photosensitivity red
      // line is structured `unavailable` because kinocut 1.16.1 exposes no detector.
      const byId = new Map(evaluation.coverage.map((entry) => [entry.checkId, entry]));
      // FP24 gave D10 (integrated loudness) and M8 (A/V duration offset) an audio
      // producer, so the coverage map reports them `produced` (FP51 surfaced this
      // stale expectation: this gated suite had not been re-run since FP24).
      for (const id of ["D10", "M8"] as const) {
        expect(byId.get(id)?.status, id).toBe("produced");
      }
      for (const id of ["M1", "M2", "P1", "P10"] as const) {
        expect(byId.get(id)?.status, id).toBe("n/a");
      }
      expect(byId.get("M11")?.status).toBe("unavailable");
      expect(byId.get("M11")?.reason).toContain("photosensitivity");
    });

    it("marks a check intentional when the exact Shot revision's manifest accepts it; a new revision inherits nothing", async () => {
      const connection = openProjectStore(join(root, "intent-store.sqlite"));
      try {
        runMigrations(connection);
        seedRevision(connection, "p1", "sha256:rev-1");
        seedRevision(connection, "p1", "sha256:rev-2");

        const manifest = {
          acceptedChecks: [{ checkId: "D12", reviewer: "director", reason: "lawful black hold" }],
        };
        putShotIntentManifest(connection, {
          projectId: "p1",
          shotId: "shot-1",
          revisionId: "sha256:rev-1",
          manifest,
          reviewer: "director",
          reason: "lawful black hold",
          createdAt: "2026-01-02T00:00:00.000Z",
        });
        const stored = getShotIntentManifest(connection, {
          projectId: "p1",
          shotId: "shot-1",
          revisionId: "sha256:rev-1",
        });
        expect(stored).not.toBeNull();

        // With the stored manifest, D12 is reported `intentional` (not a silent pass).
        const accepted = await evaluateArtifact(
          { ...measurementInput(), manifest: stored?.manifest as unknown as IntentManifest },
          { transport },
        );
        const intentionalDecision = accepted.gating?.decisions.find(
          (decision) => decision.checkId === "D12",
        );
        expect(intentionalDecision?.effectiveGate).toBe("intentional");
        expect(intentionalDecision?.intentional).toBe(true);
        expect(intentionalDecision?.matchedIntents.join(" ")).toContain("reviewer=director");

        // Without a manifest the same check stays a plain threshold verdict.
        const bare = await evaluateArtifact(measurementInput(), { transport });
        const bareDecision = bare.gating?.decisions.find((decision) => decision.checkId === "D12");
        expect(bareDecision?.effectiveGate).not.toBe("intentional");
        expect(bareDecision?.intentional).toBe(false);

        // Isolation: the next revision has no manifest and cannot inherit rev-1's.
        expect(
          getShotIntentManifest(connection, {
            projectId: "p1",
            shotId: "shot-1",
            revisionId: "sha256:rev-2",
          }),
        ).toBeNull();
      } finally {
        connection.close();
      }
    }, 300_000);

    it("degrades the produced checks to unavailable (never a pass) when kinocut is unreachable", async () => {
      const unreachableTemp = join(root, "kinocut-unreachable");
      mkdirSync(unreachableTemp, { recursive: true });
      const unreachable = createStdioKinocutTransport({
        command: join(root, "kinocut-does-not-exist.exe"),
        tempDir: unreachableTemp,
      });
      const degraded = await evaluateArtifact(measurementInput(), { transport: unreachable });

      expect(degraded.facts).toBeNull();
      expect(degraded.delivery).toBeNull();
      expect(degraded.unavailableReason).toBeTruthy();
      expect(degraded.coverage.some((entry) => entry.status === "produced")).toBe(false);
      const byId = new Map(degraded.coverage.map((entry) => [entry.checkId, entry]));
      expect(byId.get("D1")?.status).toBe("unavailable");
      expect(byId.get("M9")?.status).toBe("unavailable");
      // A check with no applicable producer stays n/a regardless of the failure.
      expect(byId.get("P1")?.status).toBe("n/a");
    }, 120_000);

    it("the producer source introduces no second media tool (I-13)", () => {
      const srcDir = fileURLToPath(new URL("../src", import.meta.url));
      const files = readdirSync(srcDir, { recursive: true, encoding: "utf8" }).filter((name) =>
        name.endsWith(".ts"),
      );
      expect(files.length).toBeGreaterThan(0);
      for (const name of files) {
        const source = readFileSync(join(srcDir, name), "utf8");
        expect(source, name).not.toMatch(/node:child_process/);
        expect(source, name).not.toMatch(/\bchild_process\b/);
        expect(source, name).not.toMatch(/\bspawn\s*\(/);
        expect(source, name).not.toMatch(/\bexec(File|Sync)?\s*\(/);
      }
      // The only media package the producers reach is the sole FFmpeg call point.
      const producers = readFileSync(join(srcDir, "producers.ts"), "utf8");
      expect(producers).toContain('from "@motion/export-ffmpeg"');
    });
  },
);
