// M7-01 — three-stage selector pipeline tests.

import { describe, expect, it } from "vitest";

import type { LibraryScope, LibrarySelectionMeta } from "../library/contract.js";

import {
  FRONTIER_PACK_AUTHORING_ACCEPTANCE_RULES,
  SelectorError,
  createLocalHeuristicSelectorPort,
  filterSelectorCandidates,
  inferGapRoute,
  recallTopCandidates,
  selectAssetWithPort,
  type ScoredCandidate,
  type SelectorCandidate,
  type SelectorQuery,
  type SelectorPort,
} from "./index.js";

const DEFAULT_META: LibrarySelectionMeta = {
  intentSummary: "Revenue dashboard metrics chart with KPI cards",
  domains: ["analytics", "dashboard"],
  supportedAspects: ["16:9", "1:1"],
  recommendedFrames: [60, 300],
  capacity: {
    textSlots: 4,
    maxHeadlineChars: 40,
    maxDataItems: 6,
    acceptsMediaSlot: true,
  },
  tempo: "balanced",
  negativeUseCases: ["photorealistic live action"],
  originTier: "community-verified",
};

const DEFAULT_QUERY: SelectorQuery = {
  intent: "Revenue dashboard metrics chart",
  aspect: "16:9",
  targetFrames: 150,
  requiredTextSlots: 2,
  headlineChars: 30,
  dataItemCount: 4,
  needsMediaSlot: true,
  allowedLicenses: ["CC0-1.0"],
  viewerScope: { projectId: "project-1", workspaceId: "workspace-1" },
  domains: ["analytics"],
  tags: ["dashboard"],
};

interface CandidateInput {
  readonly id: string;
  readonly title?: string;
  readonly description?: string;
  readonly tags?: readonly string[];
  readonly ready?: boolean;
  /** `null` omits the license declaration entirely. */
  readonly license?: string | null;
  readonly declaredScope?: LibraryScope;
  /** `null` omits `selectionMeta` entirely. */
  readonly meta?: LibrarySelectionMeta | null;
}

function makeCandidate(input: CandidateInput): SelectorCandidate {
  const digest = `sha256:${input.id.repeat(64).slice(0, 64)}`;
  return {
    pin: { id: input.id, version: "1.0.0", digest },
    kind: "recipe",
    title: input.title ?? input.id,
    ready: input.ready ?? true,
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.tags !== undefined ? { tags: input.tags } : {}),
    ...(input.license === null ? {} : { license: input.license ?? "CC0-1.0" }),
    ...(input.declaredScope !== undefined ? { declaredScope: input.declaredScope } : {}),
    ...(input.meta === null ? {} : { selectionMeta: input.meta ?? DEFAULT_META }),
  };
}

function query(overrides: Partial<SelectorQuery> = {}): SelectorQuery {
  return { ...DEFAULT_QUERY, ...overrides };
}

function expectSelectorError(run: () => unknown, code: SelectorError["code"]): void {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(SelectorError);
    expect((error as SelectorError).code).toBe(code);
    return;
  }
  throw new Error("expected a SelectorError");
}

async function expectSelectorErrorAsync(
  run: () => Promise<unknown>,
  code: SelectorError["code"],
): Promise<void> {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(SelectorError);
    expect((error as SelectorError).code).toBe(code);
    return;
  }
  throw new Error("expected a SelectorError");
}

describe("M7-01 selector stage 1 — hard filter", () => {
  it("keeps only ready candidates that satisfy aspect, frames, capacity, license and scope", () => {
    const eligible = makeCandidate({ id: "eligible" });
    const candidates = [
      eligible,
      makeCandidate({ id: "not-ready", ready: false }),
      makeCandidate({
        id: "wrong-aspect",
        meta: { ...DEFAULT_META, supportedAspects: ["9:16"] },
      }),
      makeCandidate({
        id: "frames-too-short",
        meta: { ...DEFAULT_META, recommendedFrames: [10, 100] },
      }),
      makeCandidate({
        id: "too-few-text-slots",
        meta: { ...DEFAULT_META, capacity: { ...DEFAULT_META.capacity, textSlots: 1 } },
      }),
      makeCandidate({
        id: "headline-too-long",
        meta: { ...DEFAULT_META, capacity: { ...DEFAULT_META.capacity, maxHeadlineChars: 10 } },
      }),
      makeCandidate({
        id: "too-many-data-items",
        meta: { ...DEFAULT_META, capacity: { ...DEFAULT_META.capacity, maxDataItems: 2 } },
      }),
      makeCandidate({
        id: "no-media-slot",
        meta: { ...DEFAULT_META, capacity: { ...DEFAULT_META.capacity, acceptsMediaSlot: false } },
      }),
      makeCandidate({ id: "bad-license", license: "proprietary" }),
      makeCandidate({ id: "no-license", license: null }),
      makeCandidate({ id: "no-selection-meta", meta: null }),
    ];

    const filtered = filterSelectorCandidates(candidates, DEFAULT_QUERY);
    expect(filtered.map((candidate) => candidate.pin.id)).toEqual(["eligible"]);
  });

  it("enforces declared scope visibility", () => {
    const candidates = [
      makeCandidate({ id: "global", declaredScope: { kind: "global" } }),
      makeCandidate({
        id: "workspace-ok",
        declaredScope: { kind: "workspace", workspaceId: "workspace-1" },
      }),
      makeCandidate({
        id: "workspace-other",
        declaredScope: { kind: "workspace", workspaceId: "workspace-2" },
      }),
      makeCandidate({
        id: "project-ok",
        declaredScope: { kind: "project", projectId: "project-1" },
      }),
      makeCandidate({
        id: "project-other",
        declaredScope: { kind: "project", projectId: "project-2" },
      }),
    ];
    const filtered = filterSelectorCandidates(candidates, DEFAULT_QUERY);
    expect(filtered.map((candidate) => candidate.pin.id)).toEqual([
      "global",
      "workspace-ok",
      "project-ok",
    ]);
  });

  it("treats omitted optional limits as no declared limit", () => {
    const candidate = makeCandidate({
      id: "unbounded",
      meta: {
        ...DEFAULT_META,
        capacity: { textSlots: 4 },
      },
    });
    expect(filterSelectorCandidates([candidate], query({ needsMediaSlot: false }))).toHaveLength(1);
  });

  it("rejects invalid queries with SELECTOR_INVALID_INPUT", () => {
    expectSelectorError(
      () => filterSelectorCandidates([], query({ intent: "   " })),
      "SELECTOR_INVALID_INPUT",
    );
    expectSelectorError(
      () => filterSelectorCandidates([], query({ aspect: "4:3" as never })),
      "SELECTOR_INVALID_INPUT",
    );
    expectSelectorError(
      () => filterSelectorCandidates([], query({ targetFrames: -1 })),
      "SELECTOR_INVALID_INPUT",
    );
  });
});

describe("M7-01 selector stage 2 — deterministic recall", () => {
  it("ranks lexical, domain and tag overlap ahead of unrelated candidates", () => {
    const matches = makeCandidate({
      id: "dashboard-chart",
      title: "Revenue dashboard metrics chart",
      tags: ["dashboard", "analytics"],
    });
    const unrelated = makeCandidate({
      id: "cooking-card",
      title: "Cooking recipe card",
      description: "Ingredients and oven timings",
      tags: ["food"],
      meta: {
        ...DEFAULT_META,
        intentSummary: "Cooking recipe card with ingredients",
        domains: ["food"],
        negativeUseCases: [],
      },
    });
    const second = makeCandidate({
      id: "metrics-table",
      title: "Metrics table",
      tags: ["dashboard"],
      meta: {
        ...DEFAULT_META,
        intentSummary: "Metrics table with revenue rows",
        domains: ["analytics"],
        negativeUseCases: [],
      },
    });

    const recalled = recallTopCandidates([unrelated, second, matches], DEFAULT_QUERY);
    expect(recalled.map((candidate) => candidate.pin.id)).toEqual([
      "dashboard-chart",
      "metrics-table",
      "cooking-card",
    ]);
  });

  it("is deterministic and honours topK", () => {
    const candidates = ["a", "b", "c", "d"].map((id) =>
      makeCandidate({ id, title: `Revenue dashboard metrics chart ${id}` }),
    );
    const first = recallTopCandidates(candidates, DEFAULT_QUERY, 2);
    const second = recallTopCandidates([...candidates].reverse(), DEFAULT_QUERY, 2);
    expect(first.map((candidate) => candidate.pin.id)).toEqual(
      second.map((candidate) => candidate.pin.id),
    );
    expect(first).toHaveLength(2);
    expect(first.map((candidate) => candidate.pin.id)).toEqual(["a", "b"]);
  });

  it("penalizes candidates whose negative use cases match the intent", () => {
    const clean = makeCandidate({ id: "clean" });
    const conflicted = makeCandidate({
      id: "conflicted",
      meta: { ...DEFAULT_META, negativeUseCases: ["revenue dashboard metrics chart"] },
    });
    const recalled = recallTopCandidates([conflicted, clean], DEFAULT_QUERY);
    expect(recalled.map((candidate) => candidate.pin.id)).toEqual(["clean", "conflicted"]);
  });
});

describe("M7-01 selector stage 3 — SelectorPort decision and gap routing", () => {
  it("selects a confident winner and locks its pin", async () => {
    const strong = makeCandidate({
      id: "dashboard-chart",
      title: "Revenue dashboard metrics chart",
      tags: ["dashboard", "analytics"],
    });
    const weak = makeCandidate({
      id: "cooking-card",
      title: "Cooking recipe card",
      tags: ["food"],
      meta: {
        ...DEFAULT_META,
        intentSummary: "Cooking recipe card",
        domains: ["food"],
        negativeUseCases: [],
      },
    });

    const decision = await selectAssetWithPort(
      [weak, strong],
      DEFAULT_QUERY,
      createLocalHeuristicSelectorPort(),
    );

    expect(decision.decision).toBe("selected");
    if (decision.decision !== "selected") throw new Error("expected selected");
    expect(decision.pin.id).toBe("dashboard-chart");
    expect(decision.confidence).toBeGreaterThanOrEqual(0.65);
    expect(decision.stageStats.afterStage1).toBe(2);
    expect(decision.stageStats.afterStage2).toBe(2);
    expect(decision.ranked[0]?.candidate.pin.id).toBe("dashboard-chart");
  });

  it("emits a frontier-pack-authoring gap ticket below the threshold", async () => {
    const candidate = makeCandidate({ id: "dashboard-chart" });
    const gapQuery = query({
      intent: "quantum physics simulation of entangled particles",
      domains: [],
      tags: [],
      needsMediaSlot: false,
    });

    const decision = await selectAssetWithPort(
      [candidate],
      gapQuery,
      createLocalHeuristicSelectorPort(),
    );

    expect(decision.decision).toBe("gap");
    if (decision.decision !== "gap") throw new Error("expected gap");
    expect(decision.confidence).toBeLessThan(0.65);
    expect(decision.gapTicket.gapRoute).toBe("frontier-pack-authoring");
    expect(decision.gapTicket.slotRequirements).toEqual({
      textSlots: 2,
      headlineChars: 30,
      dataItemCount: 4,
      needsMediaSlot: false,
    });
    expect(decision.gapTicket.acceptanceChecklist).toHaveLength(4);
    expect(decision.gapTicket.acceptanceChecklist).toBe(FRONTIER_PACK_AUTHORING_ACCEPTANCE_RULES);
    expect(decision.gapTicket.missingCapability.reasons.length).toBeGreaterThan(0);
  });

  it("routes photoreal/audio gaps to aigc-media", async () => {
    const decision = await selectAssetWithPort(
      [],
      query({ intent: "photorealistic b-roll footage of a city at dusk", needsMediaSlot: false }),
      createLocalHeuristicSelectorPort(),
    );
    expect(decision.decision).toBe("gap");
    if (decision.decision !== "gap") throw new Error("expected gap");
    expect(decision.gapTicket.gapRoute).toBe("aigc-media");
    expect(decision.gapTicket.requiredOutputs).toContain("video/mp4");
    expect(decision.gapTicket.missingCapability.reasons[0]).toBe(
      "no candidate survived Stage-1 hard filtering",
    );
  });

  it("infers the gap route deterministically", () => {
    expect(
      inferGapRoute(query({ intent: "abstract particle flow effect", needsMediaSlot: false })),
    ).toBe("frontier-pack-authoring");
    expect(
      inferGapRoute(query({ intent: "voice narration", domains: [], needsMediaSlot: false })),
    ).toBe("aigc-media");
    expect(inferGapRoute(query({ needsMediaSlot: true }))).toBe("aigc-media");
  });

  it("accepts a host port that returns calibrated probabilities", async () => {
    const candidate = makeCandidate({ id: "dashboard-chart" });
    const port: SelectorPort = {
      async scoreCandidates(_query, topCandidates) {
        return topCandidates.map((entry) => ({ candidate: entry, probability: 0.91 }));
      },
    };
    const decision = await selectAssetWithPort([candidate], DEFAULT_QUERY, port);
    expect(decision.decision).toBe("selected");
    if (decision.decision !== "selected") throw new Error("expected selected");
    expect(decision.confidence).toBe(0.91);
  });

  it("rejects probabilities outside [0, 1]", async () => {
    const candidate = makeCandidate({ id: "dashboard-chart" });
    const port: SelectorPort = {
      async scoreCandidates(_query, topCandidates) {
        return topCandidates.map((entry) => ({ candidate: entry, probability: 1.2 }));
      },
    };
    await expectSelectorErrorAsync(
      () => selectAssetWithPort([candidate], DEFAULT_QUERY, port),
      "SELECTOR_INVALID_PROBABILITY",
    );
  });

  it("rejects a port that scores a candidate it was not given", async () => {
    const candidate = makeCandidate({ id: "dashboard-chart" });
    const stranger = makeCandidate({ id: "dashboard-chart-stranger" });
    const port: SelectorPort = {
      async scoreCandidates() {
        return [{ candidate: stranger, probability: 0.9 }] as readonly ScoredCandidate[];
      },
    };
    await expectSelectorErrorAsync(
      () => selectAssetWithPort([candidate], DEFAULT_QUERY, port),
      "SELECTOR_PORT_VIOLATION",
    );
  });

  it("honours a caller-provided confidence threshold", async () => {
    const candidate = makeCandidate({ id: "dashboard-chart" });
    const port: SelectorPort = {
      async scoreCandidates(_query, topCandidates) {
        return topCandidates.map((entry) => ({ candidate: entry, probability: 0.7 }));
      },
    };
    const gap = await selectAssetWithPort([candidate], DEFAULT_QUERY, port, {
      confidenceThreshold: 0.8,
    });
    expect(gap.decision).toBe("gap");
    const selected = await selectAssetWithPort([candidate], DEFAULT_QUERY, port, {
      confidenceThreshold: 0.7,
    });
    expect(selected.decision).toBe("selected");
  });
});
