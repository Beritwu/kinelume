// FP15 (real-model step) — measurement helpers for the opencode-go review path.
//
// These helpers are ONLY used by the real-model step (gated behind REAL_MODEL=1):
// they drive the FP47 gateway with generated images to measure DeepSeek v4.1
// Flash's real image limits, and they expose a recording transport so the raw
// provider request/response statuses can be recorded without ever touching a
// credential value. Nothing here opens a socket on its own; the FP47 gateway
// remains the single egress boundary.
import { deflateSync } from "node:zlib";

import type { CasByteStore } from "@motion/project-store";
import type { CostGovernanceApi } from "@motion/core/cost";
import type {
  GatewayCallStatus,
  GatewayTransport,
  GatewayTransportResponse,
} from "@motion/core/gateway";
import {
  OPENCODE_GO_MODEL_ID,
  OPENCODE_GO_PROVIDER_ID,
  buildOpencodeGoReviewRequestBody,
  createSessionHeaderTransport,
  prepareOpencodeGoSubscriptionApproval,
  type OpencodeGoGatewayHandle,
  type OpencodeGoImagePart,
} from "./opencode-go.js";

// ---------------------------------------------------------------------------
// A recording transport (records only status + response text; never a header)
// ---------------------------------------------------------------------------

/** One recorded provider response: the raw status and decoded body text. */
export interface RecordedProviderResponse {
  readonly status: number;
  readonly bodyText: string;
}

/** A transport wrapper that records each provider response for evidence. */
export interface RecordingTransport {
  readonly transport: GatewayTransport;
  last(): RecordedProviderResponse | null;
  clear(): void;
}

/** Wraps the session-header transport so each provider response is recorded. */
export function createRecordingTransport(sessionId: string): RecordingTransport {
  const inner = createSessionHeaderTransport(sessionId);
  let last: RecordedProviderResponse | null = null;
  return {
    transport: {
      async send(request): Promise<GatewayTransportResponse> {
        const response = await inner.send(request);
        last = { status: response.status, bodyText: new TextDecoder().decode(response.body) };
        return response;
      },
    },
    last: () => last,
    clear: () => {
      last = null;
    },
  };
}

// ---------------------------------------------------------------------------
// Image generators (real encoders, no external library)
// ---------------------------------------------------------------------------

function crc32(bytes: Uint8Array): number {
  let c = ~0;
  for (let i = 0; i < bytes.length; i += 1) {
    c ^= bytes[i]!;
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (~c) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  Buffer.from(data).copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), Buffer.from(data)])), 8 + data.length);
  return new Uint8Array(out);
}

/** A valid truecolor (8-bit RGB) PNG of the given size, solid `rgb`. */
export function truecolorPng(width: number, height: number, rgb: readonly [number, number, number] = [200, 40, 40]): Uint8Array {
  const stride = 1 + width * 3;
  const raw = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y += 1) {
    raw[y * stride] = 0; // filter: none
    for (let x = 0; x < width; x += 1) {
      const offset = y * stride + 1 + x * 3;
      raw[offset] = rgb[0];
      raw[offset + 1] = rgb[1];
      raw[offset + 2] = rgb[2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: truecolor
  const parts = [
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ];
  return new Uint8Array(Buffer.concat(parts));
}

/**
 * A valid 64x64 PNG padded with a `tEXt` ancillary chunk to approximately
 * `target` bytes (the exact byte count is reported by `bytes.length`). Used to
 * binary-search the per-image byte ceiling.
 */
export function pngWithApproxBytes(target: number): Uint8Array {
  const base = truecolorPng(64, 64);
  const overhead = 12; // tEXt length + type + crc
  const dataLen = Math.max(1, target - base.length - overhead);
  const text = Buffer.alloc(dataLen, 0x41);
  text.write("Comment\u0000", 0, "latin1");
  const parts = [
    base.subarray(0, base.length - 12), // everything before IEND
    pngChunk("tEXt", new Uint8Array(text)),
    pngChunk("IEND", Buffer.alloc(0)),
  ];
  return new Uint8Array(Buffer.concat(parts.map((p) => Buffer.from(p))));
}

/** A minimal valid 1x1 JPEG (baseline) — a real encoder's output, base64-decoded. */
export function tinyJpeg(): Uint8Array {
  return new Uint8Array(
    Buffer.from(
      "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==",
      "base64",
    ),
  );
}

/** A minimal valid 1x1 lossy WebP. */
export function tinyWebp(): Uint8Array {
  return new Uint8Array(Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64"));
}

/** A minimal valid 1x1 GIF. */
export function tinyGif(): Uint8Array {
  return new Uint8Array(Buffer.from("R0lGODdhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=", "base64"));
}

// ---------------------------------------------------------------------------
// One probe through the FP47 gateway
// ---------------------------------------------------------------------------

/** The result of one GPU-free probe through the FP47 gateway. */
export interface ProbeResult {
  readonly label: string;
  readonly requestCount: number;
  readonly requestPerImageBytes: number;
  readonly requestWidth: number;
  readonly requestHeight: number;
  readonly requestMime: string;
  readonly gatewayStatus: GatewayCallStatus;
  readonly httpStatus: number | null;
  /** The provider's raw message when it refused (never a credential). */
  readonly providerMessage: string | null;
  readonly accepted: boolean;
}

/** The measurement session context shared by every probe. */
export interface ProbeSession {
  readonly handle: OpencodeGoGatewayHandle;
  readonly projectId: string;
  readonly sessionId: string;
  readonly cas: CasByteStore;
  readonly cost: CostGovernanceApi;
  readonly recording: RecordingTransport;
  /** Monotonic logical-operation counter (one ledger entry per probe). */
  seq(): number;
}

function extractProviderMessage(bodyText: string): string | null {
  if (bodyText.length === 0) return null;
  try {
    const parsed = JSON.parse(bodyText) as { error?: { message?: unknown } | string; message?: unknown };
    const error = parsed.error;
    if (typeof error === "string") return error.slice(0, 400);
    if (error !== undefined && typeof error === "object" && typeof error.message === "string") {
      return error.message.slice(0, 400);
    }
    if (typeof parsed.message === "string") return parsed.message.slice(0, 400);
  } catch {
    return bodyText.slice(0, 200);
  }
  return null;
}

/**
 * Sends one chat-completions request through the FP47 gateway as a 0-micros
 * subscription call and returns the observed statuses plus the provider's raw
 * message. Every probe uses a fresh logical paid operation so FP31's one-ledger-
 * per-op rule holds; the estimate remains 0 and the project budget stays unset.
 */
export async function probeChat(
  session: ProbeSession,
  input: {
    readonly label: string;
    readonly prompt?: string;
    readonly images: readonly OpencodeGoImagePart[];
    readonly requestMeta: {
      readonly count: number;
      readonly perImageBytes: number;
      readonly width: number;
      readonly height: number;
      readonly mime: string;
    };
  },
): Promise<ProbeResult> {
  const body = buildOpencodeGoReviewRequestBody({
    prompt: input.prompt ?? "Describe this image in one short sentence.",
    images: input.images,
    detail: "low",
  });
  const payloadRef = session.cas.putObject(body).contentHash;
  const opId = `fp15-measure-${session.projectId}-${session.seq()}`;
  const approval = await prepareOpencodeGoSubscriptionApproval(session.cost, {
    projectId: session.projectId,
    logicalPaidOperationId: opId,
    payloadRef,
  });
  session.recording.clear();
  const result = await session.handle.gateway.callExternalModel({
    providerId: OPENCODE_GO_PROVIDER_ID,
    modelId: OPENCODE_GO_MODEL_ID,
    payloadRef,
    budgetContext: {
      projectId: session.projectId,
      logicalPaidOperationId: opId,
      sessionId: session.sessionId,
      approvalId: approval.approvalId,
      priceSource: approval.priceSource,
    },
  });
  const recorded = session.recording.last();
  return {
    label: input.label,
    requestCount: input.requestMeta.count,
    requestPerImageBytes: input.requestMeta.perImageBytes,
    requestWidth: input.requestMeta.width,
    requestHeight: input.requestMeta.height,
    requestMime: input.requestMeta.mime,
    gatewayStatus: result.status,
    httpStatus: recorded?.status ?? null,
    providerMessage: recorded === null ? null : extractProviderMessage(recorded.bodyText),
    accepted: result.status === "SUCCEEDED",
  };
}
