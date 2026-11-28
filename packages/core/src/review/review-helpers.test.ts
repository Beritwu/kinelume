// FP17-independent-review-channel — pure helper tests (context + MIME probe).
//
// Covers the two pure exports the channel is built on: the independent review
// context helpers (node §6 item 1) and the magic-byte review-image MIME probe
// used by the default materializer. No I/O.
import { describe, expect, it } from "vitest";

import {
  assertIndependentReviewContext,
  createAuthoringContext,
  createReviewContext,
  detectReviewImageMime,
} from "./index.js";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
const WEBP = Uint8Array.from([
  0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50,
]);

describe("§10 independent review context", () => {
  it("mints a fresh review context that shares no transcript", () => {
    const a = createReviewContext();
    const b = createReviewContext();
    expect(a.kind).toBe("review");
    expect(a.contextId).not.toBe(b.contextId);
    expect(a.sharesTranscriptWithAuthoring).toBe(false);
    expect(Object.isFrozen(a)).toBe(true);
  });

  it("accepts an independent context and rejects the authoring one", () => {
    const authoring = createAuthoringContext("authoring:1");
    expect(() => assertIndependentReviewContext(authoring, createReviewContext())).not.toThrow();

    expect(() =>
      assertIndependentReviewContext(authoring, {
        contextId: "authoring:1",
        kind: "review",
        sharesTranscriptWithAuthoring: false,
      }),
    ).toThrowError(/not independent/);

    expect(() =>
      assertIndependentReviewContext(authoring, {
        contextId: "review:shared",
        kind: "review",
        sharesTranscriptWithAuthoring: true,
      }),
    ).toThrowError(/not independent/);

    expect(() =>
      assertIndependentReviewContext(authoring, {
        contextId: "review:x",
        kind: "authoring" as never,
        sharesTranscriptWithAuthoring: false,
      }),
    ).toThrowError(/not independent/);
  });

  it("rejects an empty authoring context id", () => {
    expect(() => createAuthoringContext("")).toThrowError(/non-empty/);
  });
});

describe("§10 review-image MIME probe", () => {
  it("detects the png/jpeg/webp allowlist", () => {
    expect(detectReviewImageMime(PNG)).toBe("image/png");
    expect(detectReviewImageMime(JPEG)).toBe("image/jpeg");
    expect(detectReviewImageMime(WEBP)).toBe("image/webp");
  });

  it("returns null for a non-image (json) payload", () => {
    expect(detectReviewImageMime(Buffer.from('{"reading-time":true}'))).toBeNull();
    expect(detectReviewImageMime(new Uint8Array())).toBeNull();
  });
});
