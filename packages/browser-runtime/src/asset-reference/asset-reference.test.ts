import { describe, expect, it } from "vitest";

import type { AssetReference } from "./contract.js";
import { isValidAssetReference } from "./validation.js";
import {
  AssetNotFoundError,
  InMemoryAssetResolver,
} from "./testing/in-memory-asset-resolver.js";

const VALID_HASH = `sha256:${"a".repeat(64)}`;

function validReference(
  overrides: Partial<AssetReference> = {},
): AssetReference {
  return {
    contentHash: VALID_HASH,
    mimeType: "image/png",
    sizeBytes: 1024,
    ...overrides,
  };
}

describe("isValidAssetReference", () => {
  it("accepts a well-formed content-addressed reference", () => {
    expect(isValidAssetReference(validReference())).toBe(true);
  });

  it("accepts an optional originalFilename when it is a string", () => {
    expect(
      isValidAssetReference(validReference({ originalFilename: "logo.png" })),
    ).toBe(true);
  });

  it("rejects a contentHash without the sha256: prefix", () => {
    expect(
      isValidAssetReference(validReference({ contentHash: "abc123" })),
    ).toBe(false);
  });

  it("rejects a contentHash with a non-hex body", () => {
    expect(
      isValidAssetReference(
        validReference({ contentHash: "sha256:not-hex-value" }),
      ),
    ).toBe(false);
  });

  it("rejects a negative sizeBytes", () => {
    expect(isValidAssetReference(validReference({ sizeBytes: -1 }))).toBe(false);
  });

  it("rejects a non-integer sizeBytes", () => {
    expect(isValidAssetReference(validReference({ sizeBytes: 1.5 }))).toBe(
      false,
    );
  });

  it("rejects a non-number sizeBytes", () => {
    expect(
      isValidAssetReference(
        validReference({ sizeBytes: "1024" as unknown as number }),
      ),
    ).toBe(false);
  });

  it("rejects a malformed mimeType", () => {
    expect(isValidAssetReference(validReference({ mimeType: "image" }))).toBe(
      false,
    );
  });

  it("rejects a non-string originalFilename", () => {
    expect(
      isValidAssetReference(
        validReference({ originalFilename: 7 as unknown as string }),
      ),
    ).toBe(false);
  });

  it("rejects null and undefined", () => {
    expect(isValidAssetReference(null)).toBe(false);
    expect(isValidAssetReference(undefined)).toBe(false);
  });

  it("rejects non-object values", () => {
    expect(isValidAssetReference("sha256:abc")).toBe(false);
    expect(isValidAssetReference(42)).toBe(false);
  });
});

describe("InMemoryAssetResolver", () => {
  it("resolves a registered contentHash to its data-url form", async () => {
    const resolver = new InMemoryAssetResolver();
    resolver.register(VALID_HASH, { kind: "data-url", url: "data:image/png;base64,AAAA" });

    const resolution = await resolver.resolve(validReference());

    expect(resolution.kind).toBe("data-url");
    if (resolution.kind === "data-url") {
      expect(resolution.url.length).toBeGreaterThan(0);
    }
  });

  it("resolves a registered contentHash to its file-path form", async () => {
    const resolver = new InMemoryAssetResolver(
      new Map([[VALID_HASH, { kind: "file-path", path: "/tmp/asset.bin" }]]),
    );

    const resolution = await resolver.resolve(validReference());

    expect(resolution).toEqual({ kind: "file-path", path: "/tmp/asset.bin" });
  });

  it("rejects an unregistered contentHash distinguishably from success", async () => {
    const resolver = new InMemoryAssetResolver();
    const missing = validReference({ contentHash: `sha256:${"b".repeat(64)}` });

    await expect(resolver.resolve(missing)).rejects.toBeInstanceOf(
      AssetNotFoundError,
    );
  });
});
