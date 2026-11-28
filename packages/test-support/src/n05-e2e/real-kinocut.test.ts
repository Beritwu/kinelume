// N05-07 Rendering & Export Test Harness — gated real-environment suite.
//
// Source of truth:
//   - docs/construction/N05-rendering-export/N05-07-rendering-export-test-harness.md
//     §10/§12 (environment-limited cases must be skipped and recorded honestly,
//     never faked).
//
// This suite is the ONLY place the harness reaches a real external process. It
// is gated behind `KINOCUT_E2E=1` (the same gate N05-04's own e2e uses), because
// it needs a kinocut installation on PATH; the default regression run must not
// depend on that. The render steps still use the deterministic adapters so no
// second runtime (Chrome download / Remotion browser) is required.
//
// Construction Record note: in this environment kinocut is not installed, so
// this suite is skipped and was NOT executed; the default in-memory suite is the
// executed evidence. The gated result is therefore not claimed as verified.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createStdioKinocutTransport } from "@motion/export-ffmpeg";
import type { ProjectStoreConnection } from "@motion/project-store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createTestDbConnection,
  disposeTestDbConnection,
} from "../fixtures/project-state/index.js";
import {
  N05_E2E_COMPOSITION,
  N05_E2E_RENDER_RANGE,
  collectN05Evidence,
  createExportInvokerWithTransport,
  extractN05FrameEvidenceViaKinocut,
  recomputeFinalArtifactHash,
  runN05EndToEnd,
  sha256OfBuffer,
  type N05EndToEndDirs,
} from "./index.js";

const enabled = process.env.KINOCUT_E2E === "1";

let connection: ProjectStoreConnection;
let dirs: N05EndToEndDirs;
let evidenceDir: string;

beforeEach(() => {
  connection = createTestDbConnection();
  dirs = {
    renderDir: mkdtempSync(join(tmpdir(), "n05-07-real-render-")),
    outputRoot: mkdtempSync(join(tmpdir(), "n05-07-real-remotion-")),
    finalDir: mkdtempSync(join(tmpdir(), "n05-07-real-final-")),
  };
  evidenceDir = mkdtempSync(join(tmpdir(), "n05-07-real-evidence-"));
});

afterEach(() => {
  disposeTestDbConnection(connection);
  rmSync(dirs.renderDir, { recursive: true, force: true });
  rmSync(dirs.outputRoot, { recursive: true, force: true });
  rmSync(dirs.finalDir, { recursive: true, force: true });
  rmSync(evidenceDir, { recursive: true, force: true });
});

describe.skipIf(!enabled)("N05-07 gated real kinocut end-to-end (KINOCUT_E2E=1)", () => {
  it(
    "exports the N05 end-to-end chain through the real kinocut client and records artifact + frame evidence",
    async () => {
      const transport = createStdioKinocutTransport({ tempDir: dirs.finalDir });
      const result = await runN05EndToEnd(connection, dirs, {
        assetForm: "component",
        exportInvoker: createExportInvokerWithTransport(transport),
      });

      if (!result.outcome.ok) {
        throw new Error(
          `real kinocut export failed at stage ${result.outcome.stage}: ` +
            result.outcome.diagnostics.map((d) => d.message).join("; "),
        );
      }
      const receipt = result.receipt;
      if (receipt === null) throw new Error("expected a receipt from the real export");

      expect(receipt.renderer.selectedRendererId).toBe("remotion");
      expect(receipt.renderedArtifacts).toHaveLength(
        N05_E2E_RENDER_RANGE.endFrame - N05_E2E_RENDER_RANGE.startFrame,
      );
      expect(recomputeFinalArtifactHash(result)).toBe(receipt.finalArtifact.contentHash);

      // N05-FIX-01: the pinned kinocut returns `thumbnail_base64: null` for the single-shot
      // `create-from-images` export (raw output recorded in N05-FIX-01-evidence/raw), so the
      // export receipt carries no thumbnail. Real frame evidence is taken from the FINAL
      // exported MP4 by a real `extract-frame` through the same Kinocut client (I-13), never
      // from a pre-seeded or fake frame.
      expect(receipt.frameEvidence).toBeNull();
      const extracted = await extractN05FrameEvidenceViaKinocut(result, {
        transport,
        outputDir: join(evidenceDir, "extract"),
        fps: N05_E2E_COMPOSITION.fps,
      });
      expect(extracted.artifactContentHash).toBe(receipt.finalArtifact.contentHash);

      const evidence = collectN05Evidence(result, evidenceDir, extracted);
      expect(evidence.finalArtifact.contentHash).toBe(receipt.finalArtifact.contentHash);
      expect(evidence.frameEvidence).not.toBeNull();
      expect(evidence.frameEvidence?.source).toBe("kinocut-extract-frame");
      expect(evidence.frameEvidence?.contentHash).toBe(extracted.frameSha256);
      expect(evidence.frameEvidence?.extract?.artifactContentHash).toBe(
        receipt.finalArtifact.contentHash,
      );
      expect(sha256OfBuffer(readFileSync(evidence.frameEvidence?.recordedPath as string))).toBe(
        extracted.frameSha256,
      );

      // Negative control: with no real frame evidence the record stays null, which the
      // non-null assertion above rejects. The assertion is not loosened.
      const withoutFrame = collectN05Evidence(result, join(evidenceDir, "negative-control"));
      expect(withoutFrame.frameEvidence).toBeNull();

      // Re-extraction: the same frame of the same artifact hashes identically.
      const again = await extractN05FrameEvidenceViaKinocut(result, {
        transport,
        outputDir: join(evidenceDir, "extract-again"),
        fps: N05_E2E_COMPOSITION.fps,
      });
      expect(again.frameSha256).toBe(extracted.frameSha256);
      expect(again.artifactContentHash).toBe(extracted.artifactContentHash);
      process.stdout.write(`[N05-07-E2E] ${JSON.stringify(evidence)}\n`);
    },
    240_000,
  );
});
