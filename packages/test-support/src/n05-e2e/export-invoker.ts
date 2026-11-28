// N05-07 Rendering & Export Test Harness — the in-memory kinocut invoker.
//
// Source of truth:
//   - docs/construction/N05-rendering-export/N05-07-rendering-export-test-harness.md
//     §6.2 (the export step must run through the N05-04 public interface) and §8
//     (never build a second FFmpeg call point; never bypass
//     `packages/export-ffmpeg`).
//
// This module imports the real `exportViaKinocut` from the one FFmpeg call point
// (I-13) and drives it through the same transport seam N05-04 documents for
// tests. The external kinocut process is the ONLY substituted part: path
// validation, timeline canonicalization/hashing, transport invocation, output
// re-reading/hashing, mime/duration mapping and frame-evidence decoding all
// remain the production N05-04 client.
import { writeFileSync } from "node:fs";

import type { ExportInvoker } from "@motion/core";
import {
  exportViaKinocut,
  type KinocutImageSequenceInvocation,
  type KinocutInvocation,
  type KinocutProbeInvocation,
  type KinocutRawResult,
  type KinocutTransport,
  type KinocutTransportDescriptor,
} from "@motion/export-ffmpeg";

import { fakeDeliveryContainerBytes, fakeFrameEvidenceBytes } from "./artifacts.js";

/** The in-memory transport, exposing the invocations it observed. */
export interface HarnessKinocutTransport extends KinocutTransport {
  readonly calls: KinocutInvocation[];
  readonly imageSequenceCalls: KinocutImageSequenceInvocation[];
  readonly probeCalls: KinocutProbeInvocation[];
}

/**
 * Build a scriptable, side-effect-free kinocut transport.
 *
 * `invoke` writes a deterministic container payload to the requested output
 * path and returns a kinocut-shaped JSON success line, so the real N05-04 client
 * observes a normal successful export without spawning kinocut or FFmpeg.
 */
export function createHarnessKinocutTransport(label: string): HarnessKinocutTransport {
  const calls: KinocutInvocation[] = [];
  const imageSequenceCalls: KinocutImageSequenceInvocation[] = [];
  const probeCalls: KinocutProbeInvocation[] = [];
  const descriptor: KinocutTransportDescriptor = { kind: "in-memory", command: "kino" };

  return {
    calls,
    imageSequenceCalls,
    probeCalls,
    describe: () => descriptor,
    invoke: async (invocation: KinocutInvocation): Promise<KinocutRawResult> => {
      calls.push(invocation);
      writeFileSync(invocation.outputPath, fakeDeliveryContainerBytes(label));
      const stdout = JSON.stringify({
        success: true,
        output_path: invocation.outputPath,
        duration: 1,
        resolution: "64x64",
        format: "mp4",
        thumbnail_base64: fakeFrameEvidenceBytes(label).toString("base64"),
        warnings: [],
      });
      return {
        command: "kino",
        argv: ["--format", "json", "edit", "<timeline>", "-o", invocation.outputPath],
        kinocutVersion: "1.16.0",
        exitCode: 0,
        stdout,
        stderr: "",
        timedOut: false,
        stdoutBytes: Buffer.byteLength(stdout, "utf8"),
        stderrBytes: 0,
        wallClockMs: 1,
      };
    },
    imageSequence: async (
      invocation: KinocutImageSequenceInvocation,
    ): Promise<KinocutRawResult> => {
      imageSequenceCalls.push(invocation);
      writeFileSync(invocation.outputPath, fakeDeliveryContainerBytes(label));
      const stdout = JSON.stringify({
        success: true,
        output_path: invocation.outputPath,
        duration: 1,
        resolution: "64x64",
        format: "mp4",
        operation: "create_from_images",
        thumbnail_base64: fakeFrameEvidenceBytes(label).toString("base64"),
        warnings: [],
      });
      return {
        command: "kino",
        argv: ["--format", "json", "create-from-images", "--list", "<list>", "-f", String(invocation.fps)],
        kinocutVersion: "1.16.1",
        capabilities: { exactProbe: true, exactImageSequence: true },
        exitCode: 0,
        stdout,
        stderr: "",
        timedOut: false,
        stdoutBytes: Buffer.byteLength(stdout, "utf8"),
        stderrBytes: 0,
        wallClockMs: 1,
      };
    },
    probe: async (invocation: KinocutProbeInvocation): Promise<KinocutRawResult> => {
      probeCalls.push(invocation);
      // The in-memory `edit` writes a fake MP4 container, so the authorized
      // read-only probe (`kino info`) reports a valid MP4-family payload. This
      // keeps N05-04-FIX-01's real-container validation on the production client
      // while only the external kinocut process stays substituted.
      const stdout = JSON.stringify({
        success: true,
        data: {
          path: invocation.inputPath,
          duration: 1,
          width: 64,
          height: 64,
          fps: 25,
          codec: "h264",
          audio_codec: null,
          bitrate: 22480,
          size_bytes: fakeDeliveryContainerBytes(label).byteLength,
          format: "mov,mp4,m4a,3gp,3g2,mj2",
          rotation: 0,
        },
      });
      return {
        command: "kino",
        argv: ["--format", "json", "info", invocation.inputPath],
        kinocutVersion: "1.16.0",
        exitCode: 0,
        stdout,
        stderr: "",
        timedOut: false,
        stdoutBytes: Buffer.byteLength(stdout, "utf8"),
        stderrBytes: 0,
        wallClockMs: 1,
      };
    },
    extractFrame: () => Promise.reject(new Error("extract-frame is not exercised by the N05 harness")),
    mixAudio: () => Promise.reject(new Error("mix-audio is not exercised by the N05 harness")),
    audioQuality: () => Promise.reject(new Error("video-quality-check is not exercised by the N05 harness")),
    audioWaveform: () => Promise.reject(new Error("audio-waveform is not exercised by the N05 harness")),
  };
}

/** A ready-to-inject N05-04 seam plus its observable transport. */
export interface HarnessExportInvoker {
  readonly invoker: ExportInvoker;
  readonly transport: HarnessKinocutTransport;
}

/**
 * Build the N05-05 `ExportInvoker` backed by the REAL N05-04 client.
 *
 * `exportViaKinocut` satisfies the core-side structural `ExportInvoker` seam,
 * so the orchestration (which must not import a concrete renderer/export
 * package, ARCHITECTURE.md §9 rule B) reaches post-processing only through this
 * injected function.
 */
export function createHarnessExportInvoker(label: string): HarnessExportInvoker {
  const transport = createHarnessKinocutTransport(label);
  const invoker: ExportInvoker = async (request, options) =>
    exportViaKinocut(request, { ...(options ?? {}), transport });
  return { invoker, transport };
}

/**
 * Build the N05-04-backed invoker over an arbitrary transport.
 *
 * The gated real-environment suite injects the production stdio transport here;
 * the default suite injects the in-memory one.
 */
export function createExportInvokerWithTransport(transport: KinocutTransport): ExportInvoker {
  return async (request, options) =>
    exportViaKinocut(request, { ...(options ?? {}), transport });
}
