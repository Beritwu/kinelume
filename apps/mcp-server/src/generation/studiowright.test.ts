import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createProjectCommandApi } from "@motion/core";
import { openProjectStore, readAsset, runMigrations } from "@motion/project-store";
import { createGenerationService } from "./jobs.js";
import { buildStudioWrightArgs, type StudioWrightCommandRunner } from "./studiowright.js";

const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cf0000020501025614a0c60000000049454e44ae426082",
  "hex",
);

function makeTinyWav(): Buffer {
  const numSamples = 480;
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(48000, 24);
  buf.writeUInt32LE(96000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

describe("StudioWright adapter & default Google Flow / Flow Music backend", () => {
  it("builds validated CLI args for image, video (--dry-run / --max-credits), and music create", () => {
    const imgArgs = buildStudioWrightArgs({
      kind: "image",
      prompt: "moonlit fox",
      outDir: "/tmp/out",
      model: "nano-banana-2.1",
      aspect: "16:9",
      size: "2K",
    });
    expect(imgArgs).toEqual([
      "image",
      "moonlit fox",
      "--count",
      "1",
      "--out",
      "/tmp/out",
      "--json",
      "--model",
      "nano-banana-2.1",
      "--aspect",
      "16:9",
      "--size",
      "2K",
    ]);

    const vidArgs = buildStudioWrightArgs({
      kind: "video",
      prompt: "slow harbour push-in",
      outDir: "/tmp/out",
      model: "veo-lite",
      aspect: "16:9",
      maxCredits: 25,
      dryRun: true,
    });
    expect(vidArgs).toContain("--max-credits");
    expect(vidArgs).toContain("25");
    expect(vidArgs).toContain("--dry-run");

    const musicArgs = buildStudioWrightArgs({
      kind: "audio",
      prompt: "calm piano documentary underscore",
      outDir: "/tmp/out",
      bpm: 84,
      length: "1:30",
      model: "lyria-3.5",
    });
    expect(musicArgs.slice(0, 5)).toEqual([
      "music",
      "create",
      "calm piano documentary underscore",
      "--format",
      "wav",
    ]);
    expect(musicArgs).toContain("--bpm");
    expect(musicArgs).toContain("84");
    expect(musicArgs).toContain("--length");
    expect(musicArgs).toContain("1:30");
  });

  it("defaults omitted models to Google Flow / Flow Music when FAL_KEY is unset and ingests StudioWright image & music outputs into CAS", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vm-sw-test-"));
    const casRoot = join(dir, "cas");
    mkdirSync(casRoot, { recursive: true });
    const conn = openProjectStore(join(dir, "store.sqlite"));
    try {
      runMigrations(conn);
      await createProjectCommandApi(conn).createProject({
        id: "proj-sw",
        composition: { width: 1280, height: 720, fps: 30, durationInFrames: 300 },
        seed: 1,
      });
      const svc = createGenerationService(conn, casRoot, "proj-sw");

      // 1. Default image model -> google-flow/imagen + StudioWright execution
      const imgJob = await svc.prepare("sw-img-1", {
        kind: "image",
        prompt: "storybook fox under crescent moon",
        license: "own-work",
        attribution: "Google Flow via StudioWright",
      });
      expect(imgJob.model).toBe("google-flow/imagen");

      const mockImageRunner: StudioWrightCommandRunner = async (_bin, args) => {
        const outIdx = args.indexOf("--out");
        const outDir = args[outIdx + 1]!;
        const filePath = join(outDir, "fox.png");
        writeFileSync(filePath, TINY_PNG);
        return {
          stdout: JSON.stringify({ files: [filePath], credits: 0 }),
          stderr: "",
          exitCode: 0,
        };
      };

      const imgRes = await svc.generateWithStudioWright("sw-img-1", {
        aspect: "16:9",
        runner: mockImageRunner,
      });
      expect(imgRes.dryRun).toBe(false);
      if (imgRes.dryRun) throw new Error("expected live generation");
      expect(imgRes.job.state).toBe("succeeded");
      expect(imgRes.assetRef).toMatch(/^sha256:/);
      const storedImg = readAsset(conn, "proj-sw", imgRes.assetRef!);
      expect(storedImg?.kind).toBe("image");

      // 2. Default audio model -> google-flow-music/lyria + StudioWright WAV ingestion
      const audioJob = await svc.prepare("sw-music-1", {
        kind: "audio",
        prompt: "gentle bedtime harp lullaby",
        license: "own-work",
        attribution: "Google Flow Music via StudioWright",
      });
      expect(audioJob.model).toBe("google-flow-music/lyria");

      const mockMusicRunner: StudioWrightCommandRunner = async (_bin, args) => {
        const outIdx = args.indexOf("--out");
        const outDir = args[outIdx + 1]!;
        const filePath = join(outDir, "lullaby.wav");
        writeFileSync(filePath, makeTinyWav());
        return {
          stdout: JSON.stringify({ path: filePath, credits: 5 }),
          stderr: "",
          exitCode: 0,
        };
      };

      const audioRes = await svc.generateWithStudioWright("sw-music-1", {
        bpm: 72,
        length: "1:00",
        runner: mockMusicRunner,
      });
      expect(audioRes.dryRun).toBe(false);
      if (audioRes.dryRun) throw new Error("expected live generation");
      expect(audioRes.job.state).toBe("succeeded");
      expect(audioRes.credits).toBe(5);
      const storedAudio = readAsset(conn, "proj-sw", audioRes.assetRef!);
      expect(storedAudio?.kind).toBe("audio");

      // 3. Video dry-run returns credit estimate without mutating job state
      const vidJob = await svc.prepare("sw-vid-1", {
        kind: "video",
        prompt: "slow pan over misty forest",
        license: "own-work",
        attribution: "Google Flow via StudioWright",
      });
      expect(vidJob.model).toBe("google-flow/veo");

      const dryRunner: StudioWrightCommandRunner = async () => ({
        stdout: JSON.stringify({ estimated_credits: 20 }),
        stderr: "",
        exitCode: 0,
      });
      const dryRes = await svc.generateWithStudioWright("sw-vid-1", {
        dryRun: true,
        maxCredits: 30,
        runner: dryRunner,
      });
      expect(dryRes.dryRun).toBe(true);
      expect(dryRes.credits).toBe(20);
      expect(svc.status("sw-vid-1").state).toBe("queued");

      // 4. Non-zero exit includes actionable `sw auth login` hint
      const failRunner: StudioWrightCommandRunner = async () => ({
        stdout: "",
        stderr: "not signed in",
        exitCode: 1,
      });
      await expect(
        svc.generateWithStudioWright("sw-vid-1", { runner: failRunner }),
      ).rejects.toThrow(/sw auth login/);

      conn.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
