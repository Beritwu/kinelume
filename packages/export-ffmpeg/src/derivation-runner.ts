// FP29-derivatives-license-binding — the kinocut-backed `DerivationRunner`
// (ACR-FACTORY-FP29-001 §6 item 1; owner-approved interim ACR-FACTORY-FP29-002
// option B, 2026-10-17).
//
// This is the ONE production implementation of the Core `DerivationRunner` seam
// today. It runs `kino convert` / `kino extract-audio` through the SAME
// `@motion/export-ffmpeg` stdio transport every other kinocut call uses, under
// the I-4 byte/wall-clock/process-tree quotas only. It deliberately does NOT use
// the FP30 AppContainer (the interim limitation): the FP30-FIX-01 corrective node
// (option A) replaces the seam with `createIsolationHost(...).runIsolated(...)`
// plus a host-configured decoder runtime-root grant, so the decode moves inside
// the FP30 gate without a caller change.
//
// The runner builds no FFmpeg argument or filtergraph: it forwards a typed
// operation/format/quality to the transport, which forwards a structured argv to
// kinocut (I-13).
import type { DerivationInvocation, DerivationRunResult, DerivationRunner } from "@motion/core";

import type { KinocutRawResult, KinocutTransport } from "./contracts.js";
import {
  createStdioKinocutTransport,
  type StdioKinocutTransportConfig,
} from "./kinocut-transport.js";

/** Configuration for {@link createKinocutDerivationRunner}. */
export interface KinocutDerivationRunnerConfig extends StdioKinocutTransportConfig {
  /** Transport override; defaults to the local kinocut stdio CLI. */
  readonly transport?: KinocutTransport;
}

/**
 * Create the production `DerivationRunner`: spawn kinocut for one derivation
 * recipe through the existing stdio transport.
 */
export function createKinocutDerivationRunner(
  config: KinocutDerivationRunnerConfig = {},
): DerivationRunner {
  const transport = config.transport ?? createStdioKinocutTransport(config);

  return {
    describe(): { readonly kind: string; readonly command: string } {
      const descriptor = transport.describe();
      return { kind: `kinocut-${descriptor.kind}`, command: descriptor.command };
    },

    async run(invocation: DerivationInvocation): Promise<DerivationRunResult> {
      if (invocation.operation === "extract-audio") {
        if (transport.extractAudio === undefined) {
          throw new Error("the injected kinocut transport does not implement `extract-audio`.");
        }
        const raw = await transport.extractAudio({
          operation: "extract-audio",
          inputPath: invocation.inputPath,
          outputPath: invocation.outputPath,
          format: invocation.format,
          timeoutMs: invocation.timeoutMs,
          maxStdoutBytes: invocation.maxStdoutBytes,
          maxStderrBytes: invocation.maxStderrBytes,
        });
        return toRunResult(raw);
      }
      if (transport.convert === undefined) {
        throw new Error("the injected kinocut transport does not implement `convert`.");
      }
      const raw = await transport.convert({
        operation: "convert",
        inputPath: invocation.inputPath,
        outputPath: invocation.outputPath,
        format: invocation.format,
        ...(invocation.quality !== undefined ? { quality: invocation.quality } : {}),
        timeoutMs: invocation.timeoutMs,
        maxStdoutBytes: invocation.maxStdoutBytes,
        maxStderrBytes: invocation.maxStderrBytes,
      });
      return toRunResult(raw);
    },
  };
}

function toRunResult(raw: KinocutRawResult): DerivationRunResult {
  return {
    command: raw.command,
    argv: raw.argv,
    exitCode: raw.exitCode,
    timedOut: raw.timedOut,
    stdout: raw.stdout,
    stderr: raw.stderr,
    stdoutBytes: raw.stdoutBytes,
    stderrBytes: raw.stderrBytes,
    wallClockMs: raw.wallClockMs,
    kinocutVersion: raw.kinocutVersion,
  };
}
