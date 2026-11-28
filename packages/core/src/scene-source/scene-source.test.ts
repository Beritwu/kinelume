// FP10-component-fold-in-canvas-p5-svg-gsap — scene-source registry + gate tests
// (ACR-VL-07; node document §6 item 2, §10 "未注册 hash 拒绝;篡改已注册源 → hash
// 不匹配拒绝"). Pure, no browser.
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  SceneSourceGateError,
  contentAddressOf,
  createSceneSourceRegistry,
  requireRegisteredSceneSource,
  sha256Hex,
  sha256HexOfBytes,
  utf8Bytes,
} from "./index.js";

const NODE_SHA = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

const SOURCE_A = "function scene(ctx){ ctx.fillRect(0,0,1,1); }";
const SOURCE_B = "function scene(ctx){ ctx.fillRect(1,1,2,2); }";

describe("scene-source hashing", () => {
  it("matches the published SHA-256 vectors", () => {
    expect(sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("agrees with node:crypto for ASCII and multi-byte input", () => {
    for (const text of ["hello world", "场景源", "line\nnew\tchars", "🚀 emoji"]) {
      expect(sha256Hex(text)).toBe(NODE_SHA(text));
    }
    expect(sha256HexOfBytes(utf8Bytes("场景源"))).toBe(NODE_SHA("场景源"));
  });
});

describe("scene-source registry (fail-closed gate)", () => {
  it("registers reviewed entries and addresses them by content hash", () => {
    const registry = createSceneSourceRegistry([{ id: "intro", source: SOURCE_A, reviewed: true }]);
    const hash = contentAddressOf(SOURCE_A);
    expect(registry.has(hash)).toBe(true);
    expect(registry.require(hash).source).toBe(SOURCE_A);
    expect(registry.hashes()).toEqual([hash]);
  });

  it("refuses an unregistered hash fail-closed", () => {
    const registry = createSceneSourceRegistry([{ id: "intro", source: SOURCE_A, reviewed: true }]);
    expect(registry.lookup(contentAddressOf(SOURCE_B))).toBeNull();
    expect(() => registry.require(contentAddressOf(SOURCE_B))).toThrow(SceneSourceGateError);
    try {
      registry.require(contentAddressOf(SOURCE_B));
    } catch (error) {
      expect((error as SceneSourceGateError).code).toBe("SCENE_SOURCE_NOT_REGISTERED");
    }
  });

  it("refuses an unreviewed entry at construction", () => {
    expect(() =>
      createSceneSourceRegistry([{ id: "intro", source: SOURCE_A, reviewed: false }]),
    ).toThrow(/SCENE_SOURCE_NOT_REVIEWED/);
  });

  it("refuses a malformed entry at construction", () => {
    expect(() =>
      createSceneSourceRegistry([{ id: "bad id", source: SOURCE_A, reviewed: true }]),
    ).toThrow(/SCENE_SOURCE_INVALID_ENTRY/);
    expect(() =>
      createSceneSourceRegistry([{ id: "empty", source: "   ", reviewed: true }]),
    ).toThrow(/SCENE_SOURCE_INVALID_ENTRY/);
  });

  it("detects a tampered registered source (hash mismatch)", () => {
    const registry = createSceneSourceRegistry([{ id: "intro", source: SOURCE_A, reviewed: true }]);
    const hash = contentAddressOf(SOURCE_A);
    expect(requireRegisteredSceneSource(registry, hash, SOURCE_A).id).toBe("intro");
    expect(() => requireRegisteredSceneSource(registry, hash, SOURCE_B)).toThrow(
      /SCENE_SOURCE_HASH_MISMATCH/,
    );
  });

  it("refuses duplicate ids or addresses", () => {
    expect(() =>
      createSceneSourceRegistry([
        { id: "intro", source: SOURCE_A, reviewed: true },
        { id: "intro", source: SOURCE_B, reviewed: true },
      ]),
    ).toThrow(/SCENE_SOURCE_INVALID_ENTRY/);
    expect(() =>
      createSceneSourceRegistry([
        { id: "a", source: SOURCE_A, reviewed: true },
        { id: "b", source: SOURCE_A, reviewed: true },
      ]),
    ).toThrow(/SCENE_SOURCE_INVALID_ENTRY/);
  });
});
