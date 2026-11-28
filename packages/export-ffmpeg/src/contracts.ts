// N05-04 FFmpeg On-Demand Export — public contracts.
//
// Frozen by:
//   - docs/construction/ARCHITECTURE.md §3 I-13 (唯一 FFmpeg 调用点：FFmpeg 只经
//     kinocut，禁止第二处 shell/filter 拼接) and §3 I-4 (统一资源配额三重防护).
//   - docs/construction/ARCHITECTURE.md §9 (`packages/export-ffmpeg` 是唯一批准的
//     新增包；公开 `exports`、`workspace:*`、无深层 import).
//   - docs/research/motion-mcp-arch-review/08-renderer-scope-classification.md §1.8
//     (kinocut = FFmpeg 的类型化安全外壳，后处理层，外部服务调用非 fork).
//
// This module defines the boundary shape only. It calls nothing and owns no
// FFmpeg logic: the actual FFmpeg invocation lives inside kinocut, which this
// package invokes as an external on-demand one-shot service over local stdio.
import type { DiagnosticEnvelope } from "@motion/browser-runtime/diagnostic";

/**
 * kinocut's pinned integration version.
 *
 * kinocut is an external Apache-2.0 service (PyPI package `kinocut`, CLI
 * `kino`/`kinocut`/`mcp-video`). `ARCHITECTURE.md` §3 I-13 keeps it the single
 * FFmpeg layer; this constant records the version this client was constructed
 * and proven against so a future environment drift is detectable.
 *
 * ACR-FACTORY-FP05-FIX-01 §6 item 2 (path B): the supported build is a PAIR --
 * this observed `--version` string AND the `exact-probe` capability (the
 * `--exact` option is present in `kino info --help`). The version string alone
 * is never accepted, because a patched build and a stock release can report the
 * same string. The value moves to the first official Kinocut release that
 * contains the exact probe once such a release exists; until then it is the
 * approved interim build (version string `1.16.1`).
 */
export const PINNED_KINOCUT_VERSION = "1.16.1";

/**
 * Source commit SHA of the frame-exact `create-from-images` patch the pinned
 * build is compiled from (ACR-FACTORY-FP04-FIX-01-R2 §6 items 1-3).
 *
 * The fork is `a672780966/kinocut`, branch `vm-exact-image-sequence`. The build
 * still reports `Kinocut 1.16.1`, so the version string alone cannot identify
 * it: the supported build is the (version, `exact-probe`, `exact-image-sequence`)
 * triple and this SHA is the recorded provenance of the patch. The pin is NOT
 * the upstream pull request ref (a moving target); it is this fixed commit.
 */
export const PINNED_KINOCUT_PATCHED_SOURCE_SHA =
  "5fd7ce56b993b3ebe1ba4e6658450f8a6a75bc97";

/** Environment variable that overrides the kinocut executable lookup. */
export const KINOCUT_BIN_ENV = "KINOCUT_BIN";

/**
 * Environment variable overriding the exact-probe outer wall-clock timeout (ms).
 *
 * ACR-FACTORY-FP05-FIX-01 §6 item 5: the exact probe has its own outer timeout
 * with a safe default; Kinocut's own internal limit is 600 seconds and the
 * outer limit governs. A non-positive or unparseable value falls back to the
 * safe default.
 */
export const KINOCUT_EXACT_TIMEOUT_ENV = "KINOCUT_EXACT_TIMEOUT_MS";

/**
 * Default outer wall-clock timeout (ms) for one exact probe.
 *
 * The exact mode decodes the whole stream, so it is slower than the default
 * `info`; 120_000 ms is deliberately well under kinocut's own 600 s internal
 * limit so the client-side bound always fires first (I-4).
 */
export const DEFAULT_EXACT_PROBE_TIMEOUT_MS = 120_000;

/** Default executable name resolved on `PATH` when {@link KINOCUT_BIN_ENV} is unset. */
export const DEFAULT_KINOCUT_COMMAND = "kino";

/** Default wall-clock timeout in ms for one kinocut call (mirrors kinocut's 600s). */
export const DEFAULT_EXPORT_TIMEOUT_MS = 600_000;

/** Default stdout byte ceiling in bytes (mirrors kinocut's FF-4 16 MiB). */
export const DEFAULT_MAX_STDOUT_BYTES = 16 * 1024 * 1024;

/** Default stderr byte ceiling in bytes (mirrors kinocut's FF-4 4 MiB). */
export const DEFAULT_MAX_STDERR_BYTES = 4 * 1024 * 1024;

/**
 * A single clip inside a kinocut timeline track.
 *
 * `source` is an absolute filesystem path to a rendered picture/audio file that
 * is already content-addressed by its producer. It is re-validated by this
 * package's path policy before the call (I-3), not trusted because it reached
 * the client.
 */
export interface KinocutClip {
  readonly source: string;
  readonly start?: number;
  readonly duration?: number;
  readonly trim_start?: number;
  readonly trim_end?: number;
  readonly volume?: number;
  readonly fade_in?: number;
  readonly fade_out?: number;
}

/** kinocut timeline track kinds (mirrors kinocut's `TimelineTrack.type`). */
export type KinocutTrackType = "video" | "audio" | "text" | "image";

/** A kinocut timeline track. Only the fields this client passes through are typed. */
export interface KinocutTrack {
  readonly type: KinocutTrackType;
  readonly clips?: readonly KinocutClip[];
  readonly [key: string]: unknown;
}

/** kinocut timeline export settings. */
export interface KinocutExportSettings {
  readonly format?: string;
  readonly quality?: string;
  readonly [key: string]: unknown;
}

/**
 * A kinocut JSON timeline document.
 *
 * This is kinocut's own document format (the input to `kino edit`), NOT the B′
 * boundary IR owned by `packages/protocol`. The open index signature keeps the
 * client forward-compatible with kinocut's evolving timeline fields without
 * pretending to own their schema (node §8: no second schema authority).
 */
export interface KinocutTimeline {
  readonly width?: number;
  readonly height?: number;
  readonly duration?: number;
  readonly tracks?: readonly KinocutTrack[];
  readonly export?: KinocutExportSettings;
  readonly [key: string]: unknown;
}

/** Where an export should be written, and in what container. */
export interface ExportOutputSpec {
  /** Absolute path of the output artifact. Re-validated by the path policy. */
  readonly outputPath: string;
  /** Container/format hint, e.g. `mp4`. Defaults to the timeline's own setting. */
  readonly format?: string;
  /** Quality hint, e.g. `high`. Defaults to the timeline's own setting. */
  readonly quality?: string;
}

/** A `sha256:<64 lowercase hex>` content address. */
export type ContentHash = string;

/**
 * One ordered frame handed to the frame-exact image-sequence export
 * (ACR-FACTORY-FP04-FIX-01-R2 §6 item 4).
 *
 * `path` is re-validated by the path policy (I-3) and becomes one line of the
 * kinocut list file; it never travels through argv. `contentHash` is the frame's
 * content address and is the identity recorded for the ordered input list.
 */
export interface ImageSequenceFrame {
  readonly path: string;
  readonly contentHash: ContentHash;
}

/**
 * The typed image-sequence payload: the ordered frames and the exact integer
 * frame rate the composition declared.
 *
 * v1 supports integer rates only (`Number.isInteger(fps)` and `1 <= fps <= 60`);
 * a non-integer rate is refused before any render or kinocut call. NTSC rates
 * are deferred (ACR-FACTORY-FP04-FIX-01-R2 §6 item 4).
 */
export interface ImageSequenceExport {
  readonly frames: readonly ImageSequenceFrame[];
  readonly fps: number;
}

/** Export a kinocut JSON timeline through `kino edit` (the original operation). */
export interface TimelineExportRequest {
  readonly timeline: KinocutTimeline;
  readonly outputSpec: ExportOutputSpec;
}

/**
 * Export an ordered rendered frame sequence through `kino create-from-images`.
 *
 * Exactly one of `timeline` / `imageSequence` is accepted per request.
 */
export interface ImageSequenceExportRequest {
  readonly imageSequence: ImageSequenceExport;
  readonly outputSpec: ExportOutputSpec;
}

/** Input to {@link exportViaKinocut}. Exactly one operation payload is set. */
export interface ExportRequest {
  /** The kinocut JSON timeline for the `edit` operation. */
  readonly timeline?: KinocutTimeline;
  /** The ordered frame sequence for the `image-sequence` operation. */
  readonly imageSequence?: ImageSequenceExport;
  readonly outputSpec: ExportOutputSpec;
}

/** The export operation kinds this client implements. */
export type KinocutExportOperation = "edit" | "image-sequence";

/** Structured description of the kinocut invocation, for the provenance receipt. */
export interface KinocutInvocationSummary {
  /** The operation that ran: `edit` (timeline) or `image-sequence` (frames). */
  readonly operation: KinocutExportOperation;
  /** The kinocut executable actually used (single token, never a shell line). */
  readonly command: string;
  /**
   * Structured argv passed to kinocut.
   *
   * Recorded verbatim so N05-05 can hash the invocation parameters. It is an
   * array on purpose: this client NEVER builds a shell string or a filtergraph
   * string (I-13); kinocut owns all FFmpeg argv/filter construction.
   */
  readonly argv: readonly string[];
  /** Detected kinocut version, or `null` when it could not be probed. */
  readonly kinocutVersion: string | null;
  /**
   * Content hash of the canonical JSON serialization of the timeline.
   *
   * Present for the `edit` operation; absent for `image-sequence`, whose
   * identity is {@link frameListHash}.
   */
  readonly timelineHash?: ContentHash;
  /**
   * `sha256` over the ordered frame content hashes.
   *
   * The image-sequence operation records this in place of a timeline hash
   * (ACR-FACTORY-FP04-FIX-01-R2 §6 item 3), so the receipt still identifies the
   * exact ordered input set.
   */
  readonly frameListHash?: ContentHash;
  /** Patched kinocut source commit the build came from, when attested. */
  readonly patchedSourceSha?: string | null;
  /** Capabilities attested for the executable that ran, when attested. */
  readonly capabilities?: KinocutCapabilities | null;
}

/** A content-addressed reference to the produced artifact. */
export interface ExportArtifact {
  readonly path: string;
  readonly contentHash: ContentHash;
  readonly sizeBytes: number;
  /** Best-effort MIME type derived from the container; never a security gate (I-10). */
  readonly mimeType: string;
  readonly durationSeconds: number | null;
  readonly resolution: string | null;
}

/** First-frame thumbnail captured by kinocut, kept as frame evidence. */
export interface ExportFrameEvidence {
  readonly kind: "first-frame-thumbnail";
  readonly encoding: "base64-jpeg";
  /** Base64 JPEG payload as returned by kinocut (small; safe to carry inline). */
  readonly data: string;
  /** Content hash of the decoded JPEG bytes. */
  readonly contentHash: ContentHash;
}

/** Client-observed resource usage for the call (I-4 client-side double defense). */
export interface ExportResourceUsage {
  readonly wallClockMs: number;
  readonly stdoutBytes: number;
  readonly stderrBytes: number;
  /** Bytes of the canonical timeline document sent to kinocut. */
  readonly timelineBytes: number;
}

/**
 * Result of {@link exportViaKinocut}.
 *
 * Carries every field N05-05 (atomic publish + provenance receipt) needs:
 * input timeline hash, kinocut invocation summary, content-addressed output
 * reference, resource usage, frame evidence, and unified diagnostics.
 */
export interface ExportResult {
  /**
   * Input identity hash: the canonical timeline hash for `edit`, or the ordered
   * frame-content-list hash for `image-sequence`. The field name is kept for
   * receipt compatibility; {@link KinocutInvocationSummary.operation} says which
   * identity it is.
   */
  readonly inputTimelineHash: ContentHash;
  readonly invocation: KinocutInvocationSummary;
  readonly output: ExportArtifact;
  readonly resourceUsage: ExportResourceUsage;
  readonly frameEvidence: ExportFrameEvidence | null;
  readonly diagnostics: readonly DiagnosticEnvelope[];
}

/** A parsed kinocut invocation request handed to a {@link KinocutTransport}. */
export interface KinocutInvocation {
  readonly operation: "edit";
  readonly timeline: KinocutTimeline;
  readonly timelineHash: ContentHash;
  readonly outputPath: string;
  readonly timeoutMs: number;
  readonly maxStdoutBytes: number;
  readonly maxStderrBytes: number;
}

/**
 * A parsed frame-exact image-sequence invocation handed to a
 * {@link KinocutTransport} (ACR-FACTORY-FP04-FIX-01-R2 §6 item 4).
 *
 * The transport writes the ordered absolute frame paths to a UTF-8 list file in
 * its own controlled scratch directory and invokes
 * `kino create-from-images --list <file> -f <fps> -o <out>`. No frame path ever
 * travels through argv, so a long shot cannot hit the Windows CreateProcess
 * command-line limit. Frame paths are the policy-validated real paths.
 */
export interface KinocutImageSequenceInvocation {
  readonly operation: "image-sequence";
  readonly framePaths: readonly string[];
  /** Integer frame rate, already validated to be in `[1, 60]`. */
  readonly fps: number;
  readonly outputPath: string;
  readonly timeoutMs: number;
  readonly maxStdoutBytes: number;
  readonly maxStderrBytes: number;
}

/**
 * A parsed kinocut artifact-probe request handed to a {@link KinocutTransport}.
 *
 * The probe is the node's authorized real-container validation path: it asks
 * kinocut to read the produced artifact's actual container/streams. kinocut
 * internally uses ffprobe, so FFmpeg is still reached only through kinocut
 * (I-13) — this client never invokes `ffprobe` directly.
 */
export interface KinocutProbeInvocation {
  readonly operation: "probe";
  /** Absolute path of the produced artifact to validate. */
  readonly inputPath: string;
  readonly timeoutMs: number;
  readonly maxStdoutBytes: number;
  readonly maxStderrBytes: number;
  /**
   * Opt in to the exact probe: `kino --format json info <file> --exact`.
   *
   * ACR-FACTORY-FP05-FIX-01 §6 item 3: exact mode is opt-in and used only for
   * final delivery validation, because it decodes the whole stream. Ordinary
   * probing, previews and every other caller stay on the cheap default argv
   * (`exact` omitted or `false`). Only the exact build (version + `--exact`
   * capability) supports it; a transport MUST NOT silently drop the flag.
   */
  readonly exact?: boolean;
}

/**
 * A parsed kinocut single-frame extraction request handed to a
 * {@link KinocutTransport} (FP13-inspection-evidence-artifacts, ACR §6 item 1).
 *
 * kinocut owns the decode (`kino extract-frame`), so this client never
 * spawns `ffmpeg`/`ffprobe` (I-13). The output is a picture file kinocut writes
 * to `outputPath`; the caller pre-locks `outputPath` under an allowed root.
 */
export interface KinocutFrameExtractionInvocation {
  readonly operation: "extract-frame";
  /** Absolute path of the video to extract from. */
  readonly inputPath: string;
  /** Absolute path kinocut writes the extracted picture to. */
  readonly outputPath: string;
  /** Frame timestamp in seconds (`index / fps`). */
  readonly timeSeconds: number;
  readonly timeoutMs: number;
  readonly maxStdoutBytes: number;
  readonly maxStderrBytes: number;
}

/**
 * Capabilities attested from the kinocut build that a probe result was
 * produced with.
 *
 * ACR-FACTORY-FP05-FIX-01 §6 item 1: the supported build identity is
 * (observed version string) + (`exact-probe` capability), both attested at the
 * transport, once per executable and per process. `exactProbe` is `true` when
 * `kino info --help` advertises the `--exact` option.
 */
export interface KinocutCapabilities {
  readonly exactProbe: boolean;
  /**
   * `exact-image-sequence` capability (ACR-FACTORY-FP04-FIX-01-R2 §6 item 3).
   *
   * `true` only when `create-from-images --help` advertises both the `--list`
   * file input and the rational `num/den` rate form of the patched build.
   * Optional so pre-existing fakes/observations stay source-compatible; every
   * consumer requiring it fails closed on a missing value.
   */
  readonly exactImageSequence?: boolean;
}

/**
 * One timed sound inside a `kino mix-audio` invocation (FP24-audio-mix-mux-measure,
 * ACR-FACTORY-FP24-001 §6 item 2).
 *
 * `source` is an absolute filesystem path to an audio asset already
 * content-addressed by its producer; it is re-validated by the path policy (I-3).
 * `startSeconds` offsets the clip on the mixed audio timeline; `gain` is linear;
 * the fades are linear seconds. The client composes these typed fields into
 * kinocut's own `--sounds` JSON — it never builds an FFmpeg argument or
 * filtergraph string (I-13).
 */
export interface KinocutSoundTrack {
  readonly source: string;
  readonly startSeconds: number;
  readonly gain: number;
  readonly fadeInSeconds?: number;
  readonly fadeOutSeconds?: number;
}

/**
 * A parsed kinocut mix+mux request handed to a {@link KinocutTransport}
 * (FP24, ACR-FACTORY-FP24-001 §6 item 2).
 *
 * `kino mix-audio` mixes the typed tracks into an already-rendered video and
 * writes one output with the mixed audio, copying the picture. kinocut owns all
 * FFmpeg argv/filter construction; this client only passes typed data.
 */
export interface KinocutMixAudioInvocation {
  readonly operation: "mix-audio";
  /** Absolute path of the already-rendered video. Re-validated by the policy. */
  readonly videoPath: string;
  /** The typed tracks to mix, in order. */
  readonly sounds: readonly KinocutSoundTrack[];
  /** Keep the source video's existing audio and mix into it. */
  readonly keepSourceAudio: boolean;
  /** Optional AAC bitrate hint, e.g. `192k`. */
  readonly audioBitrate?: string;
  /** Absolute path of the produced artifact. Re-validated by the policy. */
  readonly outputPath: string;
  readonly timeoutMs: number;
  readonly maxStdoutBytes: number;
  readonly maxStderrBytes: number;
}

/**
 * A parsed kinocut audio-quality read (`kino video-quality-check`) handed to a
 * {@link KinocutTransport} (FP24, ACR-FACTORY-FP24-001 §6 item 3).
 *
 * kinocut measures integrated loudness and true peak internally (ebur128); this
 * client never spawns `ffprobe`/`ffmpeg` (I-13).
 */
export interface KinocutAudioQualityInvocation {
  readonly operation: "quality-check";
  readonly inputPath: string;
  readonly timeoutMs: number;
  readonly maxStdoutBytes: number;
  readonly maxStderrBytes: number;
}

/**
 * A parsed kinocut audio-waveform read (`kino audio-waveform`) handed to a
 * {@link KinocutTransport} (FP24, ACR-FACTORY-FP24-001 §6 item 3).
 *
 * kinocut returns a per-bin peak-level series and silence regions; the client
 * derives clipping and silence facts from them (I-13).
 */
export interface KinocutAudioWaveformInvocation {
  readonly operation: "audio-waveform";
  readonly inputPath: string;
  /** Number of time segments; defaults to kinocut's own default when omitted. */
  readonly bins?: number;
  readonly timeoutMs: number;
  readonly maxStdoutBytes: number;
  readonly maxStderrBytes: number;
}

/**
 * A parsed kinocut container-format conversion request (`kino convert`) handed to
 * a {@link KinocutTransport} (FP29-derivatives-license-binding, ACR-FACTORY-FP29-001
 * §6 item 1, owner-approved interim ACR-FACTORY-FP29-002 option B).
 *
 * This is the derivation half's `video.format.*` recipe operation. kinocut owns
 * the decode and the FFmpeg argv/filtergraph construction; the client passes a
 * typed container/quality only and never spawns `ffmpeg`/`ffprobe` (I-13).
 */
export interface KinocutConvertInvocation {
  readonly operation: "convert";
  /** Absolute path of the source media. Re-validated by the caller's path policy. */
  readonly inputPath: string;
  /** Absolute path kinocut writes the converted media to. */
  readonly outputPath: string;
  /** Target container/format, e.g. `mp4` / `webm`. */
  readonly format: string;
  /** Optional quality hint, e.g. `high`. */
  readonly quality?: string;
  readonly timeoutMs: number;
  readonly maxStdoutBytes: number;
  readonly maxStderrBytes: number;
}

/**
 * A parsed kinocut audio-extraction request (`kino extract-audio`) handed to a
 * {@link KinocutTransport} (FP29-derivatives-license-binding, ACR-FACTORY-FP29-001
 * §6 item 1).
 *
 * This is the derivation half's `audio.extract.*` recipe operation. kinocut owns
 * the decode; the client never spawns `ffmpeg`/`ffprobe` (I-13).
 */
export interface KinocutExtractAudioInvocation {
  readonly operation: "extract-audio";
  /** Absolute path of the source media. Re-validated by the caller's path policy. */
  readonly inputPath: string;
  /** Absolute path kinocut writes the extracted audio to. */
  readonly outputPath: string;
  /** Target audio format, e.g. `wav`. */
  readonly format: string;
  readonly timeoutMs: number;
  readonly maxStdoutBytes: number;
  readonly maxStderrBytes: number;
}

/** Raw observation of one kinocut process invocation. */
export interface KinocutRawResult {
  readonly command: string;
  readonly argv: readonly string[];
  readonly kinocutVersion: string | null;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly stdoutBytes: number;
  readonly stderrBytes: number;
  readonly wallClockMs: number;
  /**
   * Capabilities attested for the executable this result came from, when the
   * transport performed the attestation (probe results). Omitted by transports
   * that do not attest; a consumer requiring the capability fails closed on a
   * missing value rather than assuming support.
   */
  readonly capabilities?: KinocutCapabilities;
}

/** Static description of a transport. */
export interface KinocutTransportDescriptor {
  /** `stdio-cli` is the only production kind implemented by this node. */
  readonly kind: "stdio-cli" | "in-memory";
  readonly command: string;
}

/**
 * The seam through which this package reaches kinocut.
 *
 * Production code uses {@link createStdioKinocutTransport}; tests inject an
 * in-memory fake so unit/quota behavior can be exercised without kinocut or
 * FFmpeg present. A transport MUST return raw observation only; it MUST NOT
 * build FFmpeg commands or filtergraphs.
 */
export interface KinocutTransport {
  describe(): KinocutTransportDescriptor;
  invoke(invocation: KinocutInvocation): Promise<KinocutRawResult>;
  /**
   * Validate a produced artifact's real container through kinocut's read-only
   * probe (`info`). A transport returns raw observation only; it MUST fail
   * closed (non-zero exit / no success payload) rather than assume validity.
   */
  probe(invocation: KinocutProbeInvocation): Promise<KinocutRawResult>;
  /**
   * Extract a single frame through kinocut's `extract-frame` command.
   *
   * FP13-inspection-evidence-artifacts (ACR-FACTORY-FP13-001 §6 item 1): frame
   * extraction is the sole decode path for inspection evidence and MUST go
   * through kinocut (I-13). A transport returns raw observation only; a non-zero
   * exit or a missing/failed payload is a fail-closed result the caller maps to
   * a structured error, never a silently-absent frame.
   */
  extractFrame(invocation: KinocutFrameExtractionInvocation): Promise<KinocutRawResult>;
  /**
   * Mix typed audio tracks into an already-rendered video (`kino mix-audio`).
   *
   * FP24-audio-mix-mux-measure (ACR-FACTORY-FP24-001 §6 item 2): local audio
   * mixing and muxing is the sole post-processing path for audio and MUST go
   * through kinocut (I-13). A transport returns raw observation only; it MUST NOT
   * build FFmpeg arguments or filtergraphs.
   */
  mixAudio(invocation: KinocutMixAudioInvocation): Promise<KinocutRawResult>;
  /**
   * Read integrated loudness and true peak (`kino video-quality-check`).
   *
   * FP24 (ACR-FACTORY-FP24-001 §6 item 3): the audio measurement producer's
   * loudness/true-peak source. A transport returns raw observation only.
   */
  audioQuality(invocation: KinocutAudioQualityInvocation): Promise<KinocutRawResult>;
  /**
   * Read a peak-level series and silence regions (`kino audio-waveform`).
   *
   * FP24 (ACR-FACTORY-FP24-001 §6 item 3): the audio measurement producer's
   * clipping/silence source. A transport returns raw observation only.
   */
  audioWaveform(invocation: KinocutAudioWaveformInvocation): Promise<KinocutRawResult>;
  /**
   * Convert a media container through kinocut's `convert` command.
   *
   * FP29-derivatives-license-binding (ACR-FACTORY-FP29-001 §6 item 1): a
   * derivative format conversion is a decode of source bytes and MUST go through
   * kinocut (I-13). A transport returns raw observation only; a non-zero exit or
   * a missing output is a fail-closed result the caller maps to a structured
   * error, never a silently-absent derivative.
   *
   * Optional so the in-memory test transports that do not exercise derivation
   * stay source-compatible; the production transport always implements it, and a
   * derivation runner fails closed when it is absent.
   */
  convert?(invocation: KinocutConvertInvocation): Promise<KinocutRawResult>;
  /**
   * Extract an audio track through kinocut's `extract-audio` command.
   *
   * FP29-derivatives-license-binding (ACR-FACTORY-FP29-001 §6 item 1): an audio
   * extraction is a decode of source bytes and MUST go through kinocut (I-13). A
   * transport returns raw observation only. Optional for the same reason as
   * {@link KinocutTransport.convert}.
   */
  extractAudio?(invocation: KinocutExtractAudioInvocation): Promise<KinocutRawResult>;
  /**
   * Encode an ordered frame sequence at an exact integer rate
   * (`kino create-from-images --list <file>`).
   *
   * ACR-FACTORY-FP04-FIX-01-R2 §6 items 1-4: the transport attests the
   * supported build (version + `exact-probe` + `exact-image-sequence`) before it
   * runs anything and fails closed with `KINOCUT_BUILD_UNSUPPORTED` otherwise.
   * The frame list is written to a private scratch file and removed afterwards;
   * FFmpeg stays inside kinocut (I-13).
   *
   * Optional so legacy in-memory transports that only exercise `edit` stay
   * source-compatible; an image-sequence export fails closed when it is absent.
   */
  imageSequence?(invocation: KinocutImageSequenceInvocation): Promise<KinocutRawResult>;
}

/** Options for {@link exportViaKinocut}. */
export interface ExportViaKinocutOptions {
  /** Transport override; defaults to the local kinocut stdio CLI. */
  readonly transport?: KinocutTransport;
  /** Allowed path roots for prefix locking; defaults to the output's parent dir. */
  readonly allowedRoots?: readonly string[];
  /** Wall-clock timeout in ms; defaults to {@link DEFAULT_EXPORT_TIMEOUT_MS}. */
  readonly timeoutMs?: number;
  /** stdout byte ceiling; defaults to {@link DEFAULT_MAX_STDOUT_BYTES}. */
  readonly maxStdoutBytes?: number;
  /** stderr byte ceiling; defaults to {@link DEFAULT_MAX_STDERR_BYTES}. */
  readonly maxStderrBytes?: number;
  /** Directory for the transient timeline JSON file. */
  readonly tempDir?: string;
  /** Injectable clock (ms); defaults to `Date.now`. */
  readonly now?: () => number;
}
