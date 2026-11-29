/**
 * Capture the real Workbench through Kinelume's existing native renderer.
 *
 * MOTION_CHROME_BIN=/path/to/chrome node --experimental-transform-types \
 *   --import ./e2e/repair-path/register-ts-loader.mjs \
 *   examples/kinelume-intro/proof/capture-workbench.mjs
 */
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createNativeCdpRenderEngine } from "../../../packages/renderer-native/src/native-engine.ts";

const directory = path.dirname(fileURLToPath(import.meta.url));
const sha = (value) => `sha256:${createHash("sha256").update(value).digest("hex")}`;
const entryPoint = path.join(directory, "WorkbenchCapture.tsx");
const wrapper = await readFile(entryPoint);
const engine = createNativeCdpRenderEngine({
  ...(process.env.MOTION_CHROME_BIN ? { chromeBinary: process.env.MOTION_CHROME_BIN } : {}),
  concurrency: 1,
  timeoutMs: 60_000,
});
const config = { width: 1920, height: 1080, fps: 30, durationInFrames: 1 };
const captures = [];
try {
  for (const state of ["before", "after"]) {
    const htmlPath = path.join(directory, `workbench-${state}.html`);
    const html = await readFile(htmlPath, "utf8");
    const outputPath = path.join(directory, state === "after" ? "workbench.png" : "workbench-before.png");
    const capture = await engine.captureStill({
      document: { kind: "native-composition", ref: sha(Buffer.concat([wrapper, Buffer.from(html)])), entryPoint, inputProps: { html } },
      frame: 0,
      options: { config, seed: 7, outputDir: directory, concurrency: 1, timeoutMs: 60_000 },
      outputPath,
    });
    captures.push({ state, file: path.basename(outputPath), sourceHtml: path.basename(htmlPath), sourceHtmlSha256: sha(html), contentHash: capture.contentHash, width: capture.width, height: capture.height, diagnostics: capture.diagnostics });
    console.log(`${state}: ${capture.width}x${capture.height} ${capture.contentHash}`);
  }
  await writeFile(path.join(directory, "workbench-captures.json"), `${JSON.stringify({
    schemaVersion: 1,
    renderer: "packages/renderer-native/src/native-engine.ts#createNativeCdpRenderEngine",
    method: "captureStill",
    wrapper: "WorkbenchCapture.tsx",
    wrapperSha256: sha(wrapper),
    config,
    captures,
  }, null, 2)}\n`);
} finally {
  await engine.dispose();
}
