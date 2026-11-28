import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { createProjectCommandApi, encodeMonoWav16 } from "@motion/core";
import { openProjectStore, readAsset, runMigrations } from "@motion/project-store";

import { createGenerationService } from "./jobs.js";

// Valid 1x1 transparent PNG
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

describe("Google Flow & Flow Music subscription-backed media generation", () => {
  it("prepares and fulfills Google Flow image + Flow Music audio jobs into CAS with zero FAL_KEY", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vm-google-flow-"));
    const casRoot = join(dir, "cas");
    mkdirSync(casRoot, { recursive: true });
    const conn = openProjectStore(join(dir, "store.sqlite"));
    try {
      runMigrations(conn);
      await createProjectCommandApi(conn).createProject({
        id: "proj-flow",
        composition: { width: 1280, height: 720, fps: 30, durationInFrames: 300 },
        seed: 1,
      });

      // No FAL_KEY supplied!
      const svc = createGenerationService(conn, casRoot, "proj-flow");

      const imgJob = await svc.prepare("flow-img-1", {
        kind: "image",
        model: "google-flow/imagen",
        prompt: "Storybook watercolor moonlit red fox beside a glowing forest pond",
        license: "own-work",
        attribution: "Generated via Google Flow (Google AI membership)",
      });
      expect(imgJob.state).toBe("queued");
      expect(imgJob.remote_id).toBe("https://labs.google/fx/tools/flow");

      const imgDone = svc.fulfillLocal("flow-img-1", TINY_PNG);
      expect(imgDone.state).toBe("succeeded");
      expect(imgDone.asset_ref).toMatch(/^sha256:/);
      const storedImg = readAsset(conn, "proj-flow", imgDone.asset_ref!);
      expect(storedImg?.mediaType).toBe("image/png");

      const musicJob = await svc.prepare("flow-music-1", {
        kind: "audio",
        model: "google-flow-music/lyria",
        prompt: "Gentle lullaby music box and warm strings for a kids picture book",
        license: "own-work",
        attribution: "Generated via Google Flow Music (Google AI membership)",
      });
      expect(musicJob.state).toBe("queued");
      expect(musicJob.remote_id).toBe("https://labs.google/fx/tools/music-fx");

      const wavBytes = encodeMonoWav16(new Float32Array(4800), 48_000);
      const musicDone = svc.fulfillLocal("flow-music-1", wavBytes);
      expect(musicDone.state).toBe("succeeded");
      expect(musicDone.asset_ref).toMatch(/^sha256:/);
      const storedAudio = readAsset(conn, "proj-flow", musicDone.asset_ref!);
      expect(storedAudio?.mediaType).toBe("audio/wav");

      expect(svc.listJobs().length).toBe(2);
    } finally {
      conn.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
