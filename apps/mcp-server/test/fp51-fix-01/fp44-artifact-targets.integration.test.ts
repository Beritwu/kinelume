// FP51-FIX-01 §10 tests 1-2 (real stack over the FP44 deliverables) and the
// part A artifact-target resolution: the ZERO-ARGUMENT production root, a copy
// of the FP44 run data (SQLite store + published MP4s + CAS), and the real
// kinocut probe/measurement path.
//
// The FP44 MP4s are referenced by path only and copied into a temporary
// directory; nothing is copied into the repository. Gated on `KINOCUT_E2E=1`;
// when a fixture is absent the suite skips and the evidence is registered as
// required in REQUIRED-EVIDENCE.json.
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";


import type { CheckRegistryEntry } from "@motion/verifier";

import { createMcpServerRuntime, type McpServerRuntime } from "../../src/index.js";

const enabled = process.env["KINOCUT_E2E"] === "1";

const RUN_1_DATA = "D:/Temp/fp44/run-1/data";
const RUN_2_DATA = "D:/Temp/fp44/run-2/data";
const RUN_1_ARTIFACT = `${RUN_1_DATA}/artifacts/c2b7b920e79bef6c5121f6a0924f1371011657710d31e7ba012e611724bd6521.mp4`;
const RUN_2_ARTIFACT = `${RUN_2_DATA}/artifacts/606adc0545dddc1390d6dee55f37838e6812a2c856ecaef2a315429cc1e3dc45.mp4`;

const FIXTURES_PRESENT =
  existsSync(RUN_1_ARTIFACT) && existsSync(RUN_2_ARTIFACT);

interface RunCase {
  readonly label: string;
  readonly projectId: string;
  readonly source: string;
  readonly artifactFileName: string;
  readonly frameCount: number;
  readonly durationSeconds: number;
}

const CASES: readonly RunCase[] = [
  {
    label: "run-1",
    projectId: "fp44-run-1",
    source: RUN_1_DATA,
    artifactFileName:
      "c2b7b920e79bef6c5121f6a0924f1371011657710d31e7ba012e611724bd6521.mp4",
    frameCount: 1800,
    durationSeconds: 60,
  },
  {
    label: "run-2",
    projectId: "fp44-run-2",
    source: RUN_2_DATA,
    artifactFileName:
      "606adc0545dddc1390d6dee55f37838e6812a2c856ecaef2a315429cc1e3dc45.mp4",
    frameCount: 720,
    durationSeconds: 24,
  },
];

function entry(run: { readonly entries: readonly CheckRegistryEntry[] }, id: string): CheckRegistryEntry {
  const found = run.entries.find((candidate) => candidate.id === id);
  if (found === undefined) throw new Error(`validate returned no ${id} entry`);
  return found;
}

for (const testCase of CASES) {
  describe.skipIf(!enabled || !FIXTURES_PRESENT)(
    `FP51-FIX-01 real stack ${testCase.label} (${testCase.frameCount} frames)`,
    () => {
      let dataDir: string;
      let runtime: McpServerRuntime;

      beforeEach(async () => {
        dataDir = mkdtempSync(join(tmpdir(), `fp51fix-${testCase.label}-`));
        cpSync(testCase.source, dataDir, { recursive: true });
        runtime = await createMcpServerRuntime({
          env: {},
          dataDir,
          dbPath: join(dataDir, "motion-mcp.sqlite"),
          projectId: testCase.projectId,
          outputDirectory: join(dataDir, "artifacts"),
        });
      });

      afterEach(async () => {
        await runtime.close();
        rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
      });

      it(
        "shot: target is judged against the shot (D3/D6/captions) and measurement unavailability is n/a",
        async () => {
          const ctx = { projectId: testCase.projectId, headRevisionId: "" };
          const start = Date.now();
          const run = await runtime.facade.validateTarget(ctx, {
            targetRef: `shot:${testCase.projectId}:shot-1`,
          });
          const wallMs = Date.now() - start;
          process.stdout.write(
            `[FP51-FIX-01 ${testCase.label} shot] wallMs=${wallMs} verdict=${run.verdict}\n`,
          );

          expect(wallMs).toBeLessThan(900_000);
          expect(entry(run, "D3").confidence).toBe("clean");
          expect(entry(run, "D6").confidence).toBe("clean");
          expect(entry(run, "delivery.captions").confidence).toBe("clean");
          // D12 also consumes the measured audio silence facts, so on these
          // narrated deliverables it may legitimately report a finding rather
          // than n/a. The frame-only checks must be n/a with the budget reason.
          expect(entry(run, "D12").confidence).not.toBe("clean");
          for (const id of ["M9", "P5"]) {
            expect(entry(run, id).confidence, id).toBe("n/a");
            expect(entry(run, id)["evidence-ref"]?.note ?? "", id).toContain(
              "FRAME_COUNT_OVER_LIMIT",
            );
          }
          process.stdout.write(
            `[FP51-FIX-01 ${testCase.label} shot] d12=${entry(run, "D12").confidence} ` +
              `note=${entry(run, "D12")["evidence-ref"]?.note ?? ""}\n`,
          );
        },
        900_000,
      );

      it(
        "artifact: target resolves the producing shot and returns the same entries as the shot target",
        async () => {
          const ctx = { projectId: testCase.projectId, headRevisionId: "" };
          const artifactDigest = `sha256:${testCase.artifactFileName.replace(/\.mp4$/, "")}`;
          const start = Date.now();
          const artifactRun = await runtime.facade.validateTarget(ctx, {
            targetRef: `artifact:${artifactDigest}`,
          });
          const wallMs = Date.now() - start;
          process.stdout.write(
            `[FP51-FIX-01 ${testCase.label} artifact] wallMs=${wallMs} verdict=${artifactRun.verdict}\n`,
          );
          expect(wallMs).toBeLessThan(900_000);

          expect(entry(artifactRun, "D3").confidence).toBe("clean");
          expect(entry(artifactRun, "D6").confidence).toBe("clean");
          expect(entry(artifactRun, "delivery.captions").confidence).toBe("clean");

          const shotRun = await runtime.facade.validateTarget(ctx, {
            targetRef: `shot:${testCase.projectId}:shot-1`,
          });
          expect(artifactRun.entries).toEqual(shotRun.entries);
          expect(artifactRun.verdict).toBe(shotRun.verdict);
        },
        900_000,
      );
    },
  );
}
