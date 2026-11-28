// Real MCP End-to-End 20-Second Code-Walkthrough Film Proof.
//
// Run with:
//   MOTION_RUN_E2E_PROOF=1 pnpm --filter @motion/mcp-server exec vitest run test/integration/e2e-20s-code-film.proof.test.ts
//
// Proves all 6 production wirings through the real composition root
// (SQLite + CAS + LocalAssetLibrary + ProductionStore + Remotion + Chrome + Kinocut):
//   1. `find_recipe` discovers Asset Library items;
//   2. `create_shot` / `update_shot` / `camera_move` author a 4-shot, 20.0s (600f @ 30fps) film
//      combining `vcg.character.rig`, `content.code` (typing + Magic Move morph), and `content.terminal`;
//   3. Single-shot MCP `render` + `validate` proves `runManagedProduction`, procedural SFX mux,
//      `retainEvidence`, and `visual-qa.*` checks on `validate`;
//   4. Whole-film `exportProject` renders the 20.0s 1280x720 MP4 with muxed 48kHz procedural SFX
//      and a durable `ProductionRunRecord` + `getRunReceipt(runId)`;
//   5. Workbench App-only `ui_save_library_recipe` promotes the shot + run into `LocalAssetLibrary`
//      and makes it immediately searchable via `find_recipe`.

import { copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { WORKBENCH_APP_TOOL_NAMES } from "@motion/mcp-app";
import { createStdioKinocutTransport, probeAudioFacts } from "@motion/export-ffmpeg";

import { createMcpServerRuntime } from "../../src/composition/root.js";

const RUN_PROOF = process.env["MOTION_RUN_E2E_PROOF"] === "1";
const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const EVIDENCE_DIR = join(REPO_ROOT, "docs/evidence/e2e-20s-code-film");

describe.skipIf(!RUN_PROOF)("E2E 20-Second Code-Walkthrough Film Proof via MCP", () => {
  it("produces a real 20s 1280x720 MP4 with SFX, Visual QA on validate, durable archive receipt, and Asset Library promotion", async () => {
    mkdirSync(EVIDENCE_DIR, { recursive: true });
    const workRoot = mkdtempSync(join(tmpdir(), "vm-e2e-20s-"));
    const dataDir = join(workRoot, "data");
    const outputDir = join(workRoot, "output");
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(outputDir, { recursive: true });

    const PROJECT_ID = "e2e-20s-code-film";
    let rpcSeq = 1;

    const runtime = await createMcpServerRuntime({
      projectId: PROJECT_ID,
      dataDir,
      outputDirectory: outputDir,
      useProductionDefaults: true,
      composition: { width: 1280, height: 720, fps: 30, durationInFrames: 600 },
    });

    async function callMcpTool(
      name: string,
      args: Record<string, unknown> = {},
      meta?: Record<string, unknown>,
    ) {
      const res = await runtime.dispatcher.dispatch({
        jsonrpc: "2.0",
        id: rpcSeq++,
        method: "tools/call",
        params: {
          name,
          arguments: args,
          ...(meta !== undefined ? { _meta: meta } : {}),
        },
      });
      if ("error" in res && res.error) {
        throw new Error(`MCP error on ${name}: ${JSON.stringify(res.error)}`);
      }
      const result = (
        res as { result: { isError?: boolean; content?: { type: string; text?: string }[] } }
      ).result;
      const text = result.content?.find((c) => c.type === "text")?.text ?? "{}";
      if (result.isError) {
        throw new Error(`MCP tool ${name} failed: ${text}`);
      }
      const parsed = JSON.parse(text) as Record<string, unknown>;
      return typeof parsed["result"] === "object" && parsed["result"] !== null
        ? (parsed["result"] as Record<string, unknown>)
        : parsed;
    }

    try {
      // 0. Negotiate UI extension for Workbench app-only tools
      const initRes = await runtime.dispatcher.dispatch({
        jsonrpc: "2.0",
        id: rpcSeq++,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: { extensions: { "io.modelcontextprotocol/ui": {} } },
          clientInfo: { name: "e2e-20s-proof", version: "1.0.0" },
        },
      });
      expect("error" in initRes && initRes.error).toBeFalsy();

      // 1. Verify find_recipe surfaces LocalAssetLibrary starter items
      const recipeSearch = await callMcpTool("find_recipe", { query: "code-walkthrough" });
      const initialMatches = (recipeSearch["recipes"] as unknown[]) ?? [];
      expect(initialMatches.length).toBeGreaterThanOrEqual(1);

      // 2. Verify Workbench App-only ui_list_library works
      const libList = await callMcpTool(WORKBENCH_APP_TOOL_NAMES.listLibrary, {
        projectId: PROJECT_ID,
      });
      const libItems = (libList["items"] as unknown[]) ?? [];
      expect(libItems.length).toBeGreaterThanOrEqual(2);

      // 3. Author 4 shots totaling 600 frames = 20.00s @ 30fps (150 + 165 + 150 + 135 = 600)
      const shot1 = (await callMcpTool("create_shot", { durationFrames: 150 }))["shot"] as {
        id: string;
      };
      await callMcpTool("update_shot", {
        shotId: shot1.id,
        patch: {
          capability: [
            {
              capabilityId: "vcg.character.rig",
              version: "1",
              params: {
                width: 1280,
                height: 720,
                rigFamily: "vm-humanoid-v1",
                look: "presenter-slate",
                action: "explain",
                accentColor: "#38bdf8",
                background: "#09111f",
                caption: "Video Master · Managed Production Pipeline",
              },
            },
          ],
        },
      });
      await callMcpTool(
        "transition",
        { kind: "wipe", durationFrames: 18 },
        { currentShotId: shot1.id },
      );

      const shot2 = (await callMcpTool("create_shot", { durationFrames: 165 }))["shot"] as {
        id: string;
      };
      await callMcpTool("update_shot", {
        shotId: shot2.id,
        patch: {
          capability: [
            {
              capabilityId: "content.code",
              version: "1",
              params: {
                width: 1280,
                height: 720,
                language: "typescript",
                skin: "dark-2026",
                title: "pipeline.ts",
                source: [
                  "export async function produceFilm(projectId: string) {",
                  "  const cues = deriveTimelineSfxCues(shots, offsets, 30);",
                  "  const wav = renderSfxCueTrackWav({ cues, durationFrames: 600, fps: 30 });",
                  "  const receipt = await runManagedProduction({ projectId, wav });",
                  "  return retainEvidence(receipt);",
                  "}",
                ].join("\n"),
                mode: "typing",
                typingRate: 2.5,
                fontSize: 22,
                highlight: [{ startLine: 2, endLine: 4 }],
                autoFocusZoom: true,
                callout: {
                  line: 4,
                  text: "Durable CAS receipt + SFX mux",
                },
              },
            },
          ],
        },
      });
      await callMcpTool(
        "camera_move",
        { direction: "push", durationFrames: 165, amount: 0.08 },
        { currentShotId: shot2.id },
      );
      await callMcpTool(
        "transition",
        { kind: "slide", durationFrames: 15 },
        { currentShotId: shot2.id },
      );

      const shot3 = (await callMcpTool("create_shot", { durationFrames: 150 }))["shot"] as {
        id: string;
      };
      await callMcpTool("update_shot", {
        shotId: shot3.id,
        patch: {
          capability: [
            {
              capabilityId: "content.code",
              version: "1",
              params: {
                width: 1280,
                height: 720,
                language: "typescript",
                skin: "apple-terminal-pro",
                title: "refactor.ts",
                mode: "morph",
                fontSize: 22,
                source: "async function ship(shot: Shot) {\n  return exportShot(shot);\n}",
                steps: [
                  {
                    source: [
                      "async function ship(shot: Shot) {",
                      "  const mp4 = await exportShot(shot);",
                      "  return mp4;",
                      "}",
                    ].join("\n"),
                    durationFrames: 75,
                    highlight: [{ startLine: 2, endLine: 2 }],
                  },
                  {
                    source: [
                      "async function ship(shot: Shot) {",
                      "  const run = await runManagedProduction(shot);",
                      "  const qa = await validateVisualQa(run.finalArtifact);",
                      "  await retainEvidence(run.evidenceRefs);",
                      "  return { runId: run.runId, qa };",
                      "}",
                    ].join("\n"),
                    durationFrames: 75,
                    highlight: [{ startLine: 2, endLine: 4 }],
                  },
                ],
                autoFocusZoom: true,
              },
            },
          ],
        },
      });
      await callMcpTool(
        "transition",
        { kind: "dissolve", durationFrames: 15 },
        { currentShotId: shot3.id },
      );

      const shot4 = (await callMcpTool("create_shot", { durationFrames: 135 }))["shot"] as {
        id: string;
      };
      await callMcpTool("update_shot", {
        shotId: shot4.id,
        patch: {
          capability: [
            {
              capabilityId: "content.terminal",
              version: "1",
              params: {
                width: 1280,
                height: 720,
                skin: "apple-terminal-pro",
                title: "video-master — verification",
                typingRate: 3,
                fontSize: 20,
                entries: [
                  {
                    command: "pnpm run mcp:smoke",
                    output: "MCP tools=9 (frozen) · Remotion + Chrome ready",
                    exitCode: 0,
                  },
                  {
                    command: "pnpm run validate",
                    output:
                      "SFX: 48kHz PCM16 procedural track muxed via Kinocut\nVisual QA: pops=0 · deadSpans=0 · poster=clean\nArchive: execution=succeeded · archive=durable",
                    exitCode: 0,
                  },
                ],
              },
            },
          ],
        },
      });

      // 4. Single-shot MCP `render` (Shot 2) + MCP `validate` (Visual QA + SFX + ProductionRun)
      const singleRender = await callMcpTool("render", {
        targetRef: `shot:${shot2.id}`,
        mode: "export",
      });
      expect(singleRender["ok"], JSON.stringify(singleRender)).toBe(true);
      const singleReceipt = singleRender["receipt"] as {
        productionRunId?: string;
        audio?: { outputAudioTrackCount: number };
        finalArtifact: { sizeBytes: number };
      };
      expect(singleReceipt.productionRunId).toBeTruthy();
      expect(singleReceipt.audio?.outputAudioTrackCount).toBe(1);

      const validation = await callMcpTool("validate", { targetRef: `shot:${shot2.id}` });
      const entries = (validation["entries"] as { id: string; confidence: string }[]) ?? [];
      const visualQaChecks = entries.filter((e) => e.id.startsWith("visual-qa."));
      expect(visualQaChecks.length).toBeGreaterThanOrEqual(1);

      // 5. Whole-film 20-second sequence export (4 shots + transitions + procedural SFX + durable receipt)
      const headList = await callMcpTool("list_shots", {});
      const projectExport = await runtime.facade.exportProject!({
        projectId: PROJECT_ID,
        headRevisionId: String(headList["headRevisionId"]),
      });
      expect(projectExport.ok).toBe(true);
      if (!projectExport.ok) throw new Error("exportProject failed");

      const filmReceipt = projectExport.receipt;
      expect(filmReceipt.totalFrames).toBe(600);
      expect(filmReceipt.fps).toBe(30);
      expect(filmReceipt.shots.length).toBe(4);
      expect(filmReceipt.audio?.outputAudioTrackCount).toBe(1);
      expect(filmReceipt.productionRunId).toBeTruthy();

      const filmMp4Out = join(EVIDENCE_DIR, "code-walkthrough-20s.mp4");
      copyFileSync(filmReceipt.finalArtifact.path, filmMp4Out);

      const kinocutTransport = createStdioKinocutTransport({ tempDir: join(workRoot, "probe") });
      const probed = await probeAudioFacts(filmMp4Out, {
        transport: kinocutTransport,
        allowedRoots: [EVIDENCE_DIR],
      });
      expect(probed.audioTrackCount).toBeGreaterThanOrEqual(1);

      const filmRun = runtime.productionStore!.getRunById(filmReceipt.productionRunId!);
      const filmDurableReceipt = runtime.productionStore!.getRunReceipt(
        filmReceipt.productionRunId!,
      );
      expect(filmRun?.executionStatus).toBe("succeeded");
      expect(filmRun?.archiveStatus).toBe("durable");
      expect(filmDurableReceipt).not.toBeNull();

      // 6. Promote Shot 2 + filmRun via Workbench App-only `ui_save_library_recipe`
      const promoted = await callMcpTool(WORKBENCH_APP_TOOL_NAMES.saveLibraryRecipe, {
        projectId: PROJECT_ID,
        shotId: shot2.id,
        runId: filmReceipt.productionRunId,
        id: "e2e.code-walkthrough-hero",
        title: "E2E Code Walkthrough Hero Shot",
        description: "Promoted from 20s E2E code-walkthrough film proof.",
        scope: "project",
        tags: ["e2e-promoted", "code", "dark-2026"],
      });
      const postPromoteSearch = await callMcpTool("find_recipe", { query: "e2e-promoted" });
      // S6 promotes a full multi-component V2 recipe. V2 packages are surfaced
      // through `libraryItems` (exact pin + typed payload), not the legacy
      // single-capability `recipes` projection.
      const postPromoteMatches =
        ((postPromoteSearch["recipes"] as unknown[]) ?? []).length +
        ((postPromoteSearch["libraryItems"] as unknown[]) ?? []).length;
      expect(postPromoteMatches).toBeGreaterThanOrEqual(1);
      const updatedFilmRun = runtime.productionStore!.getRunById(filmReceipt.productionRunId!);
      expect(updatedFilmRun?.reuseStatus).toBe("published");

      const proof = {
        generatedAt: new Date().toISOString(),
        projectId: PROJECT_ID,
        film: {
          mp4Path: "docs/evidence/e2e-20s-code-film/code-walkthrough-20s.mp4",
          sizeBytes: statSync(filmMp4Out).size,
          contentHash: filmReceipt.finalArtifact.contentHash,
          fps: filmReceipt.fps,
          totalFrames: filmReceipt.totalFrames,
          expectedDurationSeconds: filmReceipt.totalFrames / filmReceipt.fps,
          shotCount: filmReceipt.shots.length,
          probedByKinocut: probed,
          audio: filmReceipt.audio,
          productionRunId: filmReceipt.productionRunId,
          runExecutionStatus: updatedFilmRun?.executionStatus ?? null,
          runArchiveStatus: updatedFilmRun?.archiveStatus ?? null,
          runReuseStatus: updatedFilmRun?.reuseStatus ?? null,
          hasDurableReceipt: filmDurableReceipt !== null,
        },
        singleShotProof: {
          shotId: shot2.id,
          productionRunId: singleReceipt.productionRunId,
          audioTrackCount: singleReceipt.audio?.outputAudioTrackCount ?? 0,
          validateVerdict: validation["verdict"],
          visualQaChecks,
        },
        assetLibraryProof: {
          initialFindRecipeMatches: initialMatches.length,
          workbenchListCount: libItems.length,
          promotedPin: promoted["pin"],
          findRecipeAfterPromoteMatches: postPromoteMatches,
        },
      };
      writeFileSync(
        join(EVIDENCE_DIR, "proof.json"),
        `${JSON.stringify(proof, null, 2)}\n`,
        "utf8",
      );
    } finally {
      await runtime.close();
      rmSync(workRoot, { recursive: true, force: true });
    }
  }, 300_000);
});
