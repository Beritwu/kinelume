// M7-01 — additive `selectionMeta` Library V2 envelope tests.
// CLOSURE-S1 — remote installer URL-traversal and lifecycle fail-closed tests.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  LibraryError,
  adaptExternalV2Package,
  computeLibraryPayloadDigest,
  createLocalAssetLibrary,
  syncRemoteLibraryFromIndex,
  validateLibraryPayloadV2,
  validateLibrarySelectionMeta,
  type LibraryValidationIssue,
} from "./index.js";

const VALID_META = {
  intentSummary: "Animated revenue dashboard with KPI cards and a metric callout",
  domains: ["analytics", "dashboard"],
  supportedAspects: ["16:9", "9:16"],
  recommendedFrames: [60, 300],
  capacity: {
    textSlots: 3,
    maxHeadlineChars: 32,
    maxDataItems: 5,
    acceptsMediaSlot: true,
  },
  tempo: "balanced",
  negativeUseCases: ["photorealistic live action"],
  originTier: "community-verified",
} as const;

function basePayload(): Record<string, unknown> {
  return {
    schemaVersion: 2,
    kind: "media",
    requires: { adapterId: "renderer-canvas" },
    dependencies: [],
    parameters: [],
    content: {
      kind: "media",
      mediaKind: "image",
      assetRef: `sha256:${"a".repeat(64)}`,
      mediaType: "image/png",
    },
    provenance: {
      sourceUrl: "https://example.com/dashboard.png",
      upstreamRef: "dashboard-1",
      license: "CC0-1.0",
      attribution: "Example Studio",
    },
    declaredScope: { kind: "global" },
  };
}

function payloadWithMeta(meta: unknown): Record<string, unknown> {
  return { ...basePayload(), selectionMeta: meta };
}

function issueCodes(issues: readonly LibraryValidationIssue[]): string[] {
  return issues.map((issue) => issue.code);
}

function issuePaths(issues: readonly LibraryValidationIssue[]): string[] {
  return issues.map((issue) => issue.path);
}

describe("M7-01 LibrarySelectionMeta", () => {
  it("keeps existing V2 payloads without selectionMeta 100% valid", () => {
    const result = validateLibraryPayloadV2(basePayload());
    expect(result.valid).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it("accepts a complete, concrete selectionMeta", () => {
    const result = validateLibraryPayloadV2(payloadWithMeta(VALID_META));
    expect(result.valid).toBe(true);
    expect(result.issues).toEqual([]);
    expect(validateLibrarySelectionMeta(VALID_META).valid).toBe(true);
  });

  it("rejects unknown top-level and capacity keys", () => {
    const topLevel = validateLibrarySelectionMeta({ ...VALID_META, unsupported: true });
    expect(topLevel.valid).toBe(false);
    expect(issuePaths(topLevel.issues)).toContain("selectionMeta.unsupported");
    expect(issueCodes(topLevel.issues)).toContain("LIBRARY_UNKNOWN_FIELD");

    const capacity = validateLibrarySelectionMeta({
      ...VALID_META,
      capacity: { ...VALID_META.capacity, mystery: 1 },
    });
    expect(capacity.valid).toBe(false);
    expect(issuePaths(capacity.issues)).toContain("selectionMeta.capacity.mystery");
    expect(issueCodes(capacity.issues)).toContain("LIBRARY_UNKNOWN_FIELD");
  });

  it("rejects empty and boilerplate intent summaries fail-closed", () => {
    for (const intentSummary of ["", "   ", "Community SVG", "community svg", "template"]) {
      const result = validateLibrarySelectionMeta({ ...VALID_META, intentSummary });
      expect(result.valid).toBe(false);
      expect(issuePaths(result.issues)).toContain("selectionMeta.intentSummary");
    }
  });

  it("rejects invalid aspects, inverted frame ranges, tempo and originTier", () => {
    const aspect = validateLibrarySelectionMeta({
      ...VALID_META,
      supportedAspects: ["16:9", "4:3"],
    });
    expect(aspect.valid).toBe(false);
    expect(issuePaths(aspect.issues)).toContain("selectionMeta.supportedAspects[1]");

    const emptyAspects = validateLibrarySelectionMeta({ ...VALID_META, supportedAspects: [] });
    expect(emptyAspects.valid).toBe(false);
    expect(issuePaths(emptyAspects.issues)).toContain("selectionMeta.supportedAspects");

    const inverted = validateLibrarySelectionMeta({ ...VALID_META, recommendedFrames: [300, 60] });
    expect(inverted.valid).toBe(false);
    expect(issuePaths(inverted.issues)).toContain("selectionMeta.recommendedFrames");

    const notAPair = validateLibrarySelectionMeta({ ...VALID_META, recommendedFrames: [60] });
    expect(notAPair.valid).toBe(false);
    expect(issuePaths(notAPair.issues)).toContain("selectionMeta.recommendedFrames");

    const tempo = validateLibrarySelectionMeta({ ...VALID_META, tempo: "frantic" });
    expect(tempo.valid).toBe(false);
    expect(issuePaths(tempo.issues)).toContain("selectionMeta.tempo");

    const originTier = validateLibrarySelectionMeta({ ...VALID_META, originTier: "unknown" });
    expect(originTier.valid).toBe(false);
    expect(issuePaths(originTier.issues)).toContain("selectionMeta.originTier");
  });

  it("rejects missing fields and invalid capacity values", () => {
    const withoutTempo: Record<string, unknown> = { ...VALID_META };
    delete withoutTempo["tempo"];
    const missing = validateLibrarySelectionMeta(withoutTempo);
    expect(missing.valid).toBe(false);
    expect(issuePaths(missing.issues)).toContain("selectionMeta.tempo");

    const negative = validateLibrarySelectionMeta({
      ...VALID_META,
      capacity: { ...VALID_META.capacity, textSlots: -1 },
    });
    expect(negative.valid).toBe(false);
    expect(issuePaths(negative.issues)).toContain("selectionMeta.capacity.textSlots");
  });

  it("rejects duplicates and empty domain lists", () => {
    const duplicate = validateLibrarySelectionMeta({
      ...VALID_META,
      supportedAspects: ["16:9", "16:9"],
    });
    expect(duplicate.valid).toBe(false);
    expect(issueCodes(duplicate.issues)).toContain("LIBRARY_DUPLICATE_ID");

    const emptyDomains = validateLibrarySelectionMeta({ ...VALID_META, domains: [] });
    expect(emptyDomains.valid).toBe(false);
    expect(issuePaths(emptyDomains.issues)).toContain("selectionMeta.domains");
  });

  it("surfaces selectionMeta problems through full payload validation", () => {
    const result = validateLibraryPayloadV2(
      payloadWithMeta({ ...VALID_META, intentSummary: "Community SVG" }),
    );
    expect(result.valid).toBe(false);
    expect(issuePaths(result.issues)).toContain("selectionMeta.intentSummary");
  });
});

describe("CLOSURE-S1 remote installer URL traversal guards", () => {
  const INDEX_URL = "https://video-master-assets.local/catalog/v2-index.json";

  async function syncPaths(paths: readonly string[]): Promise<{
    readonly result: Awaited<ReturnType<typeof syncRemoteLibraryFromIndex>>;
    readonly requests: readonly string[];
  }> {
    const rootDir = mkdtempSync(join(tmpdir(), "vm-library-traversal-"));
    try {
      const library = createLocalAssetLibrary(rootDir);
      const requests: string[] = [];
      const items = paths.map((path, index) => ({
        id: `traversal.${index}`,
        version: "1.0.0",
        digest: `sha256:${String(index + 1).repeat(64)}`,
        path,
      }));
      const result = await syncRemoteLibraryFromIndex({
        library,
        indexUrl: INDEX_URL,
        projectId: "traversal-test",
        hostCompatibility: { adapters: [], rigFamilies: [] },
        fetch: async (input) => {
          requests.push(input);
          if (input === INDEX_URL) {
            return { ok: true, status: 200, json: async () => ({ items }) };
          }
          return { ok: false, status: 404, json: async () => ({}) };
        },
      });
      return { result, requests };
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
    }
  }

  it("rejects percent-encoded, backslash and root-absolute traversal fail-closed", async () => {
    const { result, requests } = await syncPaths([
      "%2e%2e/%2e%2e/etc/passwd",
      "..\\..\\etc/passwd",
      "\\etc/passwd",
    ]);

    expect(result.matchedCount).toBe(3);
    expect(result.downloadedCount).toBe(0);
    expect(result.failedCount).toBe(3);
    expect(result.errors).toHaveLength(3);
    // No package URL was ever fetched: every payload died inside the resolver.
    expect(requests).toEqual([INDEX_URL]);

    expect(result.errors[0]?.error).toMatch(/percent-encoded dots or separators/);
    expect(result.errors[1]?.error).toMatch(/backslashes/);
    expect(result.errors[2]?.error).toMatch(/backslashes/);
  });

  it("still accepts the legitimate `../packages/...` catalog layout", async () => {
    const { result, requests } = await syncPaths(["../packages/styles/example@1.0.0.json"]);
    // The URL resolves inside the repository root, so it is fetched (and only
    // then fails for the missing file, not for traversal).
    expect(requests).toEqual([
      INDEX_URL,
      "https://video-master-assets.local/packages/styles/example@1.0.0.json",
    ]);
    expect(result.errors[0]?.error).toMatch(/HTTP 404/);
  });
});

describe("CLOSURE-S1 V2 lifecycle fail-closed", () => {
  function externalEnvelope(lifecycle: unknown): Record<string, unknown> {
    const payload = basePayload();
    return {
      pin: {
        id: "media.example",
        version: "1.0.0",
        digest: computeLibraryPayloadDigest(payload),
      },
      kind: "media",
      title: "Example media",
      description: "Example media asset",
      tags: ["example"],
      payload,
      lifecycle,
    };
  }

  it("never coerces a `verified` lifecycleStage down to `compiled`", () => {
    const raw = externalEnvelope({
      lifecycleStage: "verified",
      verificationStatus: "unverified",
      verified: false,
      renderProof: null,
      evidenceRefs: [],
      downgradedPassedClaim: false,
    });
    let thrown: unknown;
    try {
      adaptExternalV2Package(raw);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(LibraryError);
    expect((thrown as LibraryError).code).toBe("LIBRARY_PROOF_INVALID");
    expect((thrown as LibraryError).message).toMatch(/lifecycleStage=verified/);
  });

  it("still accepts an honest compiled lifecycle without a render proof", () => {
    const raw = externalEnvelope({
      lifecycleStage: "compiled",
      verificationStatus: "unverified",
      verified: false,
      renderProof: null,
      evidenceRefs: [],
      downgradedPassedClaim: false,
    });
    const adapted = adaptExternalV2Package(raw);
    expect(adapted.lifecycle.lifecycleStage).toBe("compiled");
    expect(adapted.lifecycle.verified).toBe(false);
  });
});
