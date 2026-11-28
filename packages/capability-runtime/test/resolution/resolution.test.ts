// Tests for Capability Resolution & Validation
// (N03-04-capability-resolution-validation).
//
// Maps to node doc §10 (Tests Required) and §11 (Acceptance Criteria):
//   - §10 unit: a legal Primitive-level `CapabilityInvocation` resolves;
//   - §10 unit: a legal Pattern-level `CapabilityInvocation` resolves;
//   - §10 unit: a batch whose 2nd item fails is rejected fail-closed and writes
//     nothing (asserted via 0 write-port calls);
//   - §10 concurrency: two batches for the same Shot submitted "simultaneously"
//     run strictly one after another (no interleaving window), with no
//     concurrency-combining logic;
//   - §10 regression: the source contains no concurrency-resolution /
//     write-combining structure, and no parallel batch variant is exported;
//   - §11.1: a 3-item mixed batch resolves all three, writing in submission order;
//   - §11.2: a 3-item batch with an unknown id at index 1 rejects the whole batch
//     with zero writes for items 1 and 3;
//   - §11.3: concurrent same-Shot batches prove strict serialization.
//
// Google-style note: this file lives outside `src`, so it is not part of the
// package `tsconfig` `include`; it is exercised by vitest only.

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeEach, describe, expect, it } from "vitest";

import type {
  CapabilityInvocation,
  CapabilityWritePort,
} from "../../src/resolution/index.js";
import {
  buildResolutionManifest,
  createCapabilityResolver,
  resolveCapabilityInvocation,
} from "../../src/resolution/index.js";
import {
  registerBuiltinPrimitives,
  resetPrimitiveRegistry,
} from "../../src/primitives/index.js";
import {
  registerBuiltinPatterns,
  resetPatternRegistry,
} from "../../src/patterns/index.js";

function makePrimitiveInvocation(
  capabilityId: string,
  params: Record<string, unknown>,
): CapabilityInvocation {
  return { capabilityId, version: "1.0.0", params };
}

interface RecordingPort {
  readonly calls: CapabilityInvocation[][];
  readonly updateShot: CapabilityWritePort["updateShot"];
}

function makeRecordingPort(): RecordingPort {
  const calls: CapabilityInvocation[][] = [];
  return {
    calls,
    async updateShot(input) {
      calls.push([...input.patch.capability]);
      return {};
    },
  };
}

beforeEach(() => {
  resetPrimitiveRegistry();
  resetPatternRegistry();
  registerBuiltinPrimitives();
  registerBuiltinPatterns();
});

describe("N03-04 resolveCapabilityInvocation (single, pure)", () => {
  it("§10/§11: a legal Primitive-level invocation resolves to kind primitive", () => {
    const result = resolveCapabilityInvocation(
      makePrimitiveInvocation("camera.move", {
        direction: "push",
        durationInFrames: 48,
      }),
    );
    expect(result.status).toBe("resolved");
    expect(result.resolvedKind).toBe("primitive");
    expect(result.errors).toBeUndefined();
    expect(result.invocationId).toBe("camera.move@1.0.0");
  });

  it("§10/§11: a legal Pattern-level invocation resolves to kind pattern", () => {
    const result = resolveCapabilityInvocation({
      capabilityId: "camera.push-transition",
      version: "1.0.0",
      params: { "0.direction": "dolly" },
    });
    expect(result.status).toBe("resolved");
    expect(result.resolvedKind).toBe("pattern");
  });

  it("§10: an illegal Primitive argument is rejected with a precise error", () => {
    const result = resolveCapabilityInvocation(
      makePrimitiveInvocation("camera.move", {
        direction: "teleport",
        durationInFrames: 48,
      }),
    );
    expect(result.status).toBe("rejected");
    expect(result.resolvedKind).toBeUndefined();
    expect(result.errors?.some((e) => e.path === "args.direction")).toBe(true);
  });

  it("§10: a non-whitelisted Pattern override is rejected", () => {
    const result = resolveCapabilityInvocation({
      capabilityId: "camera.push-transition",
      version: "1.0.0",
      params: { "0.durationInFrames": 99 },
    });
    expect(result.status).toBe("rejected");
    expect(result.errors?.some((e) => e.path.includes("overrides"))).toBe(true);
  });

  it("§10/§11.2: an unknown capabilityId is rejected", () => {
    const result = resolveCapabilityInvocation(
      makePrimitiveInvocation("missing.capability", {}),
    );
    expect(result.status).toBe("rejected");
    expect(result.errors?.[0]?.path).toBe("capabilityId");
  });

  it("§10: a version mismatch against the registered family is rejected", () => {
    const result = resolveCapabilityInvocation({
      capabilityId: "camera.move",
      version: "9.9.9",
      params: { direction: "push", durationInFrames: 48 },
    });
    expect(result.status).toBe("rejected");
    expect(result.errors?.[0]?.path).toBe("version");
  });

  it("§10/§6: buildResolutionManifest reflects the registered kinds", () => {
    const manifest = buildResolutionManifest();
    const cameraMove = manifest.entries.find((e) => e.id === "camera.move");
    const pattern = manifest.entries.find(
      (e) => e.id === "camera.push-transition",
    );
    expect(cameraMove?.kind).toBe("primitive");
    expect(pattern?.kind).toBe("pattern");
  });
});

describe("N03-04 resolveBatchSerialized (serialized, fail-closed)", () => {
  it("§11.1: a 3-item mixed batch resolves all three and writes them in submission order", async () => {
    const resolver = createCapabilityResolver({ writePort: makeRecordingPort() });
    const invocations: CapabilityInvocation[] = [
      makePrimitiveInvocation("camera.move", {
        direction: "push",
        durationInFrames: 48,
      }),
      {
        capabilityId: "camera.push-transition",
        version: "1.0.0",
        params: { "1.style": "wipe" },
      },
      makePrimitiveInvocation("transition", {
        style: "fade",
        durationInFrames: 24,
      }),
    ];

    const results = await resolver.resolveBatchSerialized("shot-1", invocations);

    expect(results).toHaveLength(3);
    expect(results.every((r) => r.status === "resolved")).toBe(true);
    expect(results.map((r) => r.resolvedKind)).toEqual([
      "primitive",
      "pattern",
      "primitive",
    ]);
  });

  it("§11.1: the accepted batch is written exactly once, preserving order", async () => {
    const port = makeRecordingPort();
    const resolver = createCapabilityResolver({ writePort: port });
    const invocations: CapabilityInvocation[] = [
      makePrimitiveInvocation("camera.move", {
        direction: "push",
        durationInFrames: 48,
      }),
      { capabilityId: "camera.push-transition", version: "1.0.0", params: {} },
      makePrimitiveInvocation("transition", {
        style: "fade",
        durationInFrames: 24,
      }),
    ];

    await resolver.resolveBatchSerialized("shot-1", invocations);

    expect(port.calls).toHaveLength(1);
    expect(port.calls[0]?.map((c) => c.capabilityId)).toEqual([
      "camera.move",
      "camera.push-transition",
      "transition",
    ]);
  });

  it("§11.2/§10: an unknown id at index 1 rejects the whole batch with zero writes", async () => {
    const port = makeRecordingPort();
    const resolver = createCapabilityResolver({ writePort: port });
    const invocations: CapabilityInvocation[] = [
      makePrimitiveInvocation("camera.move", {
        direction: "push",
        durationInFrames: 48,
      }),
      makePrimitiveInvocation("missing.capability", {}),
      makePrimitiveInvocation("transition", {
        style: "fade",
        durationInFrames: 24,
      }),
    ];

    const results = await resolver.resolveBatchSerialized("shot-1", invocations);

    expect(results).toHaveLength(3);
    expect(results[0]?.status).toBe("resolved");
    expect(results[1]?.status).toBe("rejected");
    expect(results[2]?.status).toBe("rejected");
    expect(results[2]?.errors?.[0]?.path).toBe("batch");
    // All-or-nothing: no Project state was written for items 1 or 3.
    expect(port.calls).toHaveLength(0);
  });

  it("§10: an empty batch produces no results and no write", async () => {
    const port = makeRecordingPort();
    const resolver = createCapabilityResolver({ writePort: port });
    const results = await resolver.resolveBatchSerialized("shot-1", []);
    expect(results).toHaveLength(0);
    expect(port.calls).toHaveLength(0);
  });
});

describe("N03-04 single-writer serialization (ARCHITECTURE.md §7-1)", () => {
  it("§11.3/§10: two concurrent same-Shot batches run strictly one after another", async () => {
    const events: string[] = [];
    let callIndex = 0;
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const port: CapabilityWritePort = {
      async updateShot() {
        const n = callIndex;
        callIndex += 1;
        events.push(`${n}:start`);
        if (n === 0) {
          // Hold the first critical section open; a serialized second batch
          // must not begin until this resolves.
          await firstGate;
        }
        events.push(`${n}:end`);
        return {};
      },
    };

    const resolver = createCapabilityResolver({ writePort: port });
    const batchA: CapabilityInvocation[] = [
      makePrimitiveInvocation("camera.move", {
        direction: "push",
        durationInFrames: 48,
      }),
    ];
    const batchB: CapabilityInvocation[] = [
      makePrimitiveInvocation("transition", {
        style: "fade",
        durationInFrames: 24,
      }),
    ];

    const runA = resolver.resolveBatchSerialized("shot-1", batchA);
    const runB = resolver.resolveBatchSerialized("shot-1", batchB);

    await new Promise((resolve) => setTimeout(resolve, 0));
    // Second batch must not have entered its critical section yet.
    expect(events).toEqual(["0:start"]);

    releaseFirst?.();
    await Promise.all([runA, runB]);

    expect(events).toEqual(["0:start", "0:end", "1:start", "1:end"]);
  });

  it("§10: different Shots are independent (positive control)", async () => {
    const events: string[] = [];
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let callIndex = 0;

    const port: CapabilityWritePort = {
      async updateShot() {
        const n = callIndex;
        callIndex += 1;
        events.push(`${n}:start`);
        if (n === 0) {
          await firstGate;
        }
        events.push(`${n}:end`);
        return {};
      },
    };

    const resolver = createCapabilityResolver({ writePort: port });
    const batch: CapabilityInvocation[] = [
      makePrimitiveInvocation("camera.move", {
        direction: "push",
        durationInFrames: 48,
      }),
    ];

    const runA = resolver.resolveBatchSerialized("shot-A", batch);
    const runB = resolver.resolveBatchSerialized("shot-B", batch);

    await new Promise((resolve) => setTimeout(resolve, 0));
    // Different keys are not serialized against one another: shot-B completed
    // while shot-A is still holding its critical section open.
    expect(events[0]).toBe("0:start");
    expect(events).toContain("1:end");
    expect(events).not.toContain("0:end");

    releaseFirst?.();
    await Promise.all([runA, runB]);
    expect(events).toEqual(["0:start", "1:start", "1:end", "0:end"]);
  });
});

describe("N03-04 regression: no concurrency-resolution structure", () => {
  const RESOLUTION_SRC = fileURLToPath(
    new URL("../../src/resolution", import.meta.url),
  );

  const FORBIDDEN_TOKENS = [
    "Promise.all",
    "Promise.race",
    "priorityTable",
    "arbitrat",
    "combineWrites",
    "new Function",
    "eval(",
    "exec(",
  ];

  it("§10/§11.4: the resolution source contains no concurrency-combining structure", () => {
    const files = readdirSync(RESOLUTION_SRC).filter((name) =>
      name.endsWith(".ts"),
    );
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const source = readFileSync(join(RESOLUTION_SRC, file), "utf8");
      for (const token of FORBIDDEN_TOKENS) {
        expect(
          source.includes(token),
          `${file} must not contain ${JSON.stringify(token)}`,
        ).toBe(false);
      }
    }
  });

  it("§11.4: the public surface exposes no concurrency-resolution entry", async () => {
    const resolution = await import("../../src/resolution/index.js");
    const names = Object.keys(resolution);
    expect(names).toContain("createCapabilityResolver");
    expect(names).toContain("resolveCapabilityInvocation");
    expect(names).toContain("buildResolutionManifest");
    for (const name of names) {
      expect(
        /conflict|arbitrat|priority|combine|parallel/i.test(name),
        `unexpected concurrency-resolution export: ${name}`,
      ).toBe(false);
    }
  });
});
