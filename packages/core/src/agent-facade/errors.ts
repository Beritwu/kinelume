// CORE-AGENT-FACADE-01 — facade error taxonomy.
//
// Facade-level errors are distinct from the N02-06 `ProjectCommandError`s: they
// report a Core-side resolution failure (unparseable target, unsupported tool
// input, no renderer candidate, rejected capability) that is not a command
// validation failure. `StaleRevisionError` from the command layer propagates
// unchanged so the Gateway sees one consistent CAS error.
import type { ResolutionResult } from "@motion/capability-runtime/resolution";
import type { RendererSelectionDiagnostic } from "../renderer-selection/index.js";

/** The kind of opaque target reference a facade call was given. */
export const TARGET_KINDS = ["shot", "project", "artifact"] as const;

export type TargetKind = (typeof TARGET_KINDS)[number];

/** Raised when a `targetRef` is not a well-formed, in-session reference. */
export class TargetRefError extends Error {
  public readonly code = "invalid-target-ref";
  public readonly targetRef: string;

  public constructor(targetRef: string, message: string) {
    super(`invalid targetRef ${JSON.stringify(targetRef)}: ${message}`);
    this.name = "TargetRefError";
    this.targetRef = targetRef;
  }
}

/**
 * Raised when a tool input carries a value the frozen Runtime cannot honour
 * (for example `camera_move.amount`, which no registered N03-02 parameter
 * accepts). Rejecting is deliberate: silently discarding an advertised field
 * would be faking a capability (ACR-002).
 */
export class UnsupportedFacadeInputError extends Error {
  public readonly code = "unsupported-input";
  public readonly field: string;

  public constructor(field: string, message: string) {
    super(`unsupported input field ${JSON.stringify(field)}: ${message}`);
    this.name = "UnsupportedFacadeInputError";
    this.field = field;
  }
}

/**
 * Raised when a facade operation names a project/shot that is not part of the
 * session. Distinct from the command-layer not-found errors: the facade rejects
 * the reference before any command is dispatched.
 */
export class FacadeTargetNotFoundError extends Error {
  public readonly code = "facade-target-not-found";
  public readonly kind: "project" | "shot";
  public readonly id: string;

  public constructor(kind: "project" | "shot", id: string, owner: string) {
    super(`${owner}: no ${kind} ${JSON.stringify(id)} exists in the session project.`);
    this.name = "FacadeTargetNotFoundError";
    this.kind = kind;
    this.id = id;
  }
}

/** Raised when a B-group tool names a capability family with no registration. */
export class CapabilityFamilyUnavailableError extends Error {
  public readonly code = "capability-family-unavailable";
  public readonly capabilityId: string;

  public constructor(capabilityId: string, owner: string) {
    super(
      `${owner}: capability family ${JSON.stringify(capabilityId)} is not registered; ` +
        `the frozen tool surface must not expose a capability the Runtime lacks.`,
    );
    this.name = "CapabilityFamilyUnavailableError";
    this.capabilityId = capabilityId;
  }
}

/** Raised when N05-03 finds no selectable v1 CORE renderer for a shot. */
export class RendererUnavailableError extends Error {
  public readonly code = "renderer-unavailable";
  public readonly diagnostics: readonly RendererSelectionDiagnostic[];

  public constructor(message: string, diagnostics: readonly RendererSelectionDiagnostic[]) {
    super(message);
    this.name = "RendererUnavailableError";
    this.diagnostics = diagnostics;
  }
}

/** Raised when N03-04 rejects a capability invocation, so no write occurs. */
export class CapabilityRejectedError extends Error {
  public readonly code = "capability-rejected";
  public readonly results: readonly ResolutionResult[];

  public constructor(results: readonly ResolutionResult[]) {
    const paths = results
      .flatMap((result) => result.errors ?? [])
      .map((error) => `${error.path}: ${error.message}`)
      .join("; ");
    super(`capability invocation rejected by N03-04${paths.length > 0 ? `: ${paths}` : ""}`);
    this.name = "CapabilityRejectedError";
    this.results = results;
  }
}
