// ACR-HOST-COMPOSITE-001 — Real Zero-Argument Production Root E2E for the
// FP28/FP29 CAS Image Bridge (`ingestAsset` -> `motionCasAssets` -> `content.image` & `vcg.ui.showcase`).
//
// Env-gated on `REMOTION_E2E=1`.
// Verifies:
//   1. An image ingested via `ingestAsset` with a valid declared license (`CC-BY-4.0`)
//      can be referenced by its `sha256:` content address in `vcg.ui.showcase` and
//      `content.image`, rendering cleanly through `render(preview)` and `render(export)`.
//   2. Changing the ingested image bytes changes the rendered PNG/MP4 output hash.
//   3. An ingested image with `license: "unknown"` (or an unregistered `sha256:` hash)
//      is NOT bridged into `motionCasAssets` and fails closed at render time with
//      `IMAGE_ASSET_NOT_REGISTERED` — never fabricating or leaking unlicensed bytes.

import { deflateSync } from "node:zlib";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ingestAsset, openProjectStore } from "@motion/project-store";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMcpServerRuntime, type McpServerRuntime } from "../../src/index.js";
import type { JsonRpcResponse } from "../../src/server/jsonrpc.js";

const enabled = process.env["REMOTION_E2E"] === "1";

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c ^= bytes[i]!;
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([len, tag, data, crcBuf]);
}

function makeSolidRgbaPng(
  width: number,
  height: number,
  rgba: readonly [number, number, number, number],
): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = 1 + width * 4;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter None
    for (let x = 0; x < width; x += 1) {
      const p = rowStart + 1 + x * 4;
      raw[p] = rgba[0];
      raw[p + 1] = rgba[1];
      raw[p + 2] = rgba[2];
      raw[p + 3] = rgba[3];
    }
  }
  const idat = deflateSync(raw);
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", new Uint8Array(0)),
  ]);
}

describe.skipIf(!enabled)(
  "Mainline B — Zero-Argument Production CAS Image Bridge (FP28/FP29 -> motionCasAssets)",
  () => {
    let rootDir: string;
    let dataDir: string;
    let sourceDir: string;
    let runtime: McpServerRuntime;

    beforeAll(async () => {
      rootDir = mkdtempSync(join(tmpdir(), "vm-cas-image-bridge-"));
      dataDir = join(rootDir, "data");
      sourceDir = join(rootDir, "sources");
      mkdirSync(dataDir, { recursive: true });
      mkdirSync(sourceDir, { recursive: true });

      runtime = await createMcpServerRuntime({
        dataDir,
        projectComposition: { width: 320, height: 240, fps: 30, durationInFrames: 6 },
      });
    }, 120_000);

    afterAll(async () => {
      await runtime?.close();
      if (rootDir !== undefined) {
        rmSync(rootDir, { recursive: true, force: true });
      }
    });

    async function callTool(name: string, args: Record<string, unknown>): Promise<JsonRpcResponse> {
      return (await runtime.dispatcher.dispatch({
        jsonrpc: "2.0",
        id: Math.floor(Math.random() * 1_000_000) + 1,
        method: "tools/call",
        params: { name, arguments: args },
      })) as JsonRpcResponse;
    }

    it(
      "renders licensed FP28 PNG assets in vcg.ui.showcase & content.image and fails closed on unknown license or unadmitted hash",
      { timeout: 420_000 },
      async () => {
        const greenPath = join(sourceDir, "green-screen.png");
        const magentaPath = join(sourceDir, "magenta-screen.png");
        const unlicensedPath = join(sourceDir, "unlicensed.png");
        const otherProjectPath = join(sourceDir, "other-project.png");
        const svgPath = join(sourceDir, "vector-logo.svg");
        writeFileSync(greenPath, makeSolidRgbaPng(32, 32, [16, 220, 96, 255]));
        writeFileSync(magentaPath, makeSolidRgbaPng(32, 32, [230, 30, 180, 255]));
        writeFileSync(unlicensedPath, makeSolidRgbaPng(32, 32, [240, 200, 20, 255]));
        writeFileSync(otherProjectPath, makeSolidRgbaPng(32, 32, [20, 140, 240, 255]));
        writeFileSync(
          svgPath,
          '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#22c55e"/></svg>',
          "utf8",
        );

        const conn = openProjectStore(join(dataDir, "motion-mcp.sqlite"));
        let greenRef = "";
        let magentaRef = "";
        let unlicensedRef = "";
        let otherProjectRef = "";
        let svgRef = "";
        try {
          const casRoot = join(dataDir, "cas");
          conn.db
            .prepare(
              "INSERT OR IGNORE INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
            )
            .run(
              "isolated-other-project",
              "1",
              JSON.stringify({ width: 320, height: 240, fps: 30, durationInFrames: 6 }),
              1,
            );

          greenRef = ingestAsset(
            conn,
            casRoot,
            {
              projectId: runtime.projectId,
              source: greenPath,
              declaredKind: "image",
              license: "CC-BY-4.0",
              attribution: "Test Studio Green",
            },
            { allowedSourceRoots: [sourceDir] },
          ).ref;

          magentaRef = ingestAsset(
            conn,
            casRoot,
            {
              projectId: runtime.projectId,
              source: magentaPath,
              declaredKind: "image",
              license: "CC0-1.0",
              attribution: "Test Studio Magenta",
            },
            { allowedSourceRoots: [sourceDir] },
          ).ref;

          unlicensedRef = ingestAsset(
            conn,
            casRoot,
            {
              projectId: runtime.projectId,
              source: unlicensedPath,
              declaredKind: "image",
              license: "unknown",
            },
            { allowedSourceRoots: [sourceDir] },
          ).ref;

          otherProjectRef = ingestAsset(
            conn,
            casRoot,
            {
              projectId: "isolated-other-project",
              source: otherProjectPath,
              declaredKind: "image",
              license: "CC0-1.0",
              attribution: "Isolated Project",
            },
            { allowedSourceRoots: [sourceDir] },
          ).ref;

          svgRef = ingestAsset(
            conn,
            casRoot,
            {
              projectId: runtime.projectId,
              source: svgPath,
              declaredKind: "svg",
              license: "CC0-1.0",
              attribution: "Vector SVG",
            },
            { allowedSourceRoots: [sourceDir] },
          ).ref;
        } finally {
          conn.close();
        }

        // 1. Create shot and mount green licensed CAS image inside `vcg.ui.showcase`.
        const createResp = await callTool("create_shot", { durationFrames: 6, order: 0 });
        const created = JSON.parse(
          (createResp.result as { content: { text: string }[] }).content[0]!.text,
        ) as { result: { shot: { id: string } } };
        const shotId = created.result.shot.id;

        const updateGreen = await callTool("update_shot", {
          shotId,
          op: "patch",
          patch: {
            capability: [
              {
                capabilityId: "vcg.ui.showcase",
                version: "1",
                params: {
                  width: 320,
                  height: 240,
                  title: "Licensed Screen",
                  assetHash: greenRef,
                },
                time: { atFrame: 0, durationInFrames: 6 },
              },
            ],
          },
        });
        expect((updateGreen.result as { isError?: boolean }).isError).toBeUndefined();

        const previewGreen = await callTool("render", {
          targetRef: `shot:${shotId}`,
          mode: "preview",
        });
        expect((previewGreen.result as { isError?: boolean }).isError).toBeUndefined();
        const greenPreviewBody = JSON.parse(
          (previewGreen.result as { content: { text: string }[] }).content[0]!.text,
        ) as { result: { ok: boolean; frames: { contentHash: string }[] } };
        expect(greenPreviewBody.result.ok).toBe(true);
        const greenHash = greenPreviewBody.result.frames[0]!.contentHash;

        // 2. Swap `assetHash` to magenta licensed CAS image => rendered frame hash MUST change!
        const updateMagenta = await callTool("update_shot", {
          shotId,
          op: "patch",
          patch: {
            capability: [
              {
                capabilityId: "content.image",
                version: "1",
                params: {
                  width: 320,
                  height: 240,
                  assetHash: magentaRef,
                  fit: "cover",
                },
                time: { atFrame: 0, durationInFrames: 6 },
              },
            ],
          },
        });
        expect((updateMagenta.result as { isError?: boolean }).isError).toBeUndefined();

        const previewMagenta = await callTool("render", {
          targetRef: `shot:${shotId}`,
          mode: "preview",
        });
        expect((previewMagenta.result as { isError?: boolean }).isError).toBeUndefined();
        const magentaPreviewBody = JSON.parse(
          (previewMagenta.result as { content: { text: string }[] }).content[0]!.text,
        ) as { result: { ok: boolean; frames: { contentHash: string }[] } };
        expect(magentaPreviewBody.result.ok).toBe(true);
        expect(magentaPreviewBody.result.frames[0]!.contentHash).not.toBe(greenHash);

        // 2b. Full `mode: "export"` MP4 render on the licensed CAS image shot succeeds and records output bytes!
        const exportMagenta = await callTool("render", {
          targetRef: `shot:${shotId}`,
          mode: "export",
        });
        expect((exportMagenta.result as { isError?: boolean }).isError).toBeUndefined();
        const magentaExportBody = JSON.parse(
          (exportMagenta.result as { content: { text: string }[] }).content[0]!.text,
        ) as {
          result: {
            ok: boolean;
            artifact?: { path: string; contentHash: string };
            outputPath?: string;
          };
        };
        expect(magentaExportBody.result.ok).toBe(true);
        const mp4Path =
          magentaExportBody.result.artifact?.path ?? magentaExportBody.result.outputPath;
        if (mp4Path !== undefined) {
          expect(existsSync(mp4Path)).toBe(true);
          expect(statSync(mp4Path).size).toBeGreaterThan(256);
        }

        // 3. Unlicensed (`license: "unknown"`), cross-project (`isolated-other-project`), and
        //    non-raster `image/svg+xml` assets MUST NOT be bridged and MUST fail closed with
        //    `IMAGE_ASSET_NOT_REGISTERED`!
        for (const [label, rejectedRef] of [
          ["unlicensed", unlicensedRef],
          ["cross-project", otherProjectRef],
          ["svg-non-raster", svgRef],
        ] as const) {
          const updateRejected = await callTool("update_shot", {
            shotId,
            op: "patch",
            patch: {
              capability: [
                {
                  capabilityId: "vcg.ui.showcase",
                  version: "1",
                  params: {
                    width: 320,
                    height: 240,
                    title: `Rejected ${label}`,
                    assetHash: rejectedRef,
                  },
                  time: { atFrame: 0, durationInFrames: 6 },
                },
              ],
            },
          });
          expect((updateRejected.result as { isError?: boolean }).isError).toBeUndefined();

          const previewRejected = await callTool("render", {
            targetRef: `shot:${shotId}`,
            mode: "preview",
          });
          const rejectedResult = previewRejected.result as {
            isError?: boolean;
            content: { text: string }[];
          };
          const rejectedText = rejectedResult.content[0]?.text ?? "";
          expect(rejectedResult.isError === true || rejectedText.includes('"ok":false')).toBe(true);
          expect(rejectedText).toMatch(/IMAGE_ASSET_NOT_REGISTERED/);
        }
      },
    );
  },
);
