// FP01-session-identity-tool-surface-procedure — §10 unit tests for the
// pre-dispatch session-binding admission (ACR-FACTORY-FP01-001 §6.1).
//
// The admission mapping is exercised against a deterministic reader so every
// branch of the one-error-per-condition contract is observable:
//   blank -> unauthenticated, reserved sentinel -> anonymous-identity,
//   missing project -> project-not-found, head mismatch -> stale-revision.
// The integration proofs against a real store and real facade live in
// ../gateway/translate/session-admission.integration.test.ts.
import { describe, expect, it } from "vitest";

import { StaleRevisionError } from "@motion/core";

import { GatewayToolError } from "../gateway/errors.js";
import { assertSessionBinding, type SessionHeadReader } from "./session-binding.js";

const PROJECT = "fixture-project";
const HEAD = "sha256:head-1";

function readerOf(stored: string | null, seen?: string[]): SessionHeadReader {
  return {
    readSessionHead(ctx) {
      seen?.push(ctx.projectId);
      return stored;
    },
  };
}

function thrownBy(fn: () => void): unknown {
  try {
    fn();
    return undefined;
  } catch (error) {
    return error;
  }
}

function codeOf(fn: () => void): string | undefined {
  const error = thrownBy(fn);
  return error instanceof GatewayToolError ? error.code : undefined;
}

describe("ACR-FACTORY-FP01-001 §6.1 — one error mapping, checked in order", () => {
  it("admits a session whose claimed head equals stored truth", () => {
    expect(() =>
      assertSessionBinding(readerOf(HEAD), { projectId: PROJECT, headRevisionId: HEAD }),
    ).not.toThrow();
  });

  it("a missing or blank projectId is unauthenticated and stored truth is never read", () => {
    const seen: string[] = [];
    for (const projectId of ["", "   "]) {
      expect(
        codeOf(() => assertSessionBinding(readerOf(HEAD, seen), { projectId, headRevisionId: HEAD })),
      ).toBe("unauthenticated");
    }
    expect(seen).toEqual([]);
  });

  it("a reserved projectId sentinel is anonymous-identity and stored truth is never read", () => {
    const seen: string[] = [];
    for (const projectId of ["anonymous", "DEFAULT", " shared "]) {
      expect(
        codeOf(() => assertSessionBinding(readerOf(HEAD, seen), { projectId, headRevisionId: HEAD })),
      ).toBe("anonymous-identity");
    }
    expect(seen).toEqual([]);
  });

  it("an unknown project is project-not-found even when the head field is blank or reserved", () => {
    for (const headRevisionId of ["", "anonymous"]) {
      expect(
        codeOf(() => assertSessionBinding(readerOf(null), { projectId: PROJECT, headRevisionId })),
      ).toBe("project-not-found");
    }
  });

  it("a blank head on an existing project is unauthenticated", () => {
    for (const headRevisionId of ["", "   "]) {
      expect(
        codeOf(() => assertSessionBinding(readerOf(HEAD), { projectId: PROJECT, headRevisionId })),
      ).toBe("unauthenticated");
    }
  });

  it("a reserved head sentinel on an existing project is anonymous-identity", () => {
    for (const headRevisionId of ["anonymous", "default", "shared"]) {
      expect(
        codeOf(() => assertSessionBinding(readerOf(HEAD), { projectId: PROJECT, headRevisionId })),
      ).toBe("anonymous-identity");
    }
  });

  it("a head mismatch is stale-revision — the one Core code, no second head-mismatch code", () => {
    const error = thrownBy(() =>
      assertSessionBinding(readerOf("sha256:current"), {
        projectId: PROJECT,
        headRevisionId: "sha256:claimed",
      }),
    );
    expect(error).toBeInstanceOf(GatewayToolError);
    expect((error as GatewayToolError).code).toBe("stale-revision");
    // The gateway reuses exactly the code of Core's existing StaleRevisionError
    // (ACR-FACTORY-FP01-001 §6.1: "no second code for the same condition").
    expect(new StaleRevisionError("listShots", PROJECT, "sha256:claimed", "sha256:current").code).toBe(
      "stale-revision",
    );
  });
});
