// FP25-caption-track �?the burn-in caption component contract
// (ACR-FACTORY-FP25-001 §6 item 5; node document §6).
//
// An OPTIONAL frame-pure caption component inside the single FP09 Remotion
// composition host: it selects the active cue by FRAME ONLY (never a wall clock)
// and renders its text as an ESCAPED text node (a React string child �?no
// `dangerouslySetInnerHTML`, no raw-HTML injection path; the renderer escapes the
// dynamic text, which is I-6). A burn-in never replaces the sidecar when captions
// are declared (a burn-in-only delivery is forbidden); this module only defines
// the renderer-free cue/selection contract. The React element builder lives in
// `@motion/renderer-remotion` (renderer packages own render code).
//
// Framework-free and renderer-free: this file imports no concrete renderer and
// no `react`, so it is safe to bundle into the Remotion composition (it carries
// no node built-ins) and can be reused by the burn-in integration fixture.

/** Stable, fail-closed issue codes for the burn-in component props. */
export const CAPTION_BURN_IN_ISSUE_CODES = [
  /** A required property is missing or has the wrong type. */
  "CAPTION_BURNIN_INVALID",
  /** Two cues overlap on the frame grid. */
  "CAPTION_BURNIN_OVERLAP",
] as const;
export type CaptionBurnInIssueCode = (typeof CAPTION_BURN_IN_ISSUE_CODES)[number];

/** One cue the burn-in component can display (a half-open frame range). */
export interface CaptionBurnInCue {
  readonly startFrame: number;
  readonly endFrame: number;
  /** Plain-text body; rendered as an escaped React text child (I-6). */
  readonly text: string;
}

/** Props of the burn-in caption component. */
export interface CaptionBurnInProps {
  readonly width: number;
  readonly height: number;
  readonly cues: readonly CaptionBurnInCue[];
  readonly position?: "top" | "bottom";
  readonly fontSize?: number;
  readonly color?: string;
  readonly background?: string;
}

/** One validation problem addressed to a precise location. */
export interface CaptionBurnInIssue {
  readonly path: string;
  readonly code: CaptionBurnInIssueCode;
  readonly message: string;
}

/** The fail-closed result of validating burn-in props. */
export interface CaptionBurnInValidation {
  readonly valid: boolean;
  readonly issues: readonly CaptionBurnInIssue[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFrame(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Validates burn-in props, fail-closed: geometry must be finite non-negative
 * numbers, every cue must have an integer half-open frame range and non-empty
 * text, and no two cues may overlap. Pure; no clock, no RNG.
 */
export function validateCaptionBurnInProps(props: unknown): CaptionBurnInValidation {
  const issues: CaptionBurnInIssue[] = [];
  if (!isRecord(props)) {
    return {
      valid: false,
      issues: [{ path: "props", code: "CAPTION_BURNIN_INVALID", message: "props must be an object" }],
    };
  }
  for (const key of ["width", "height"] as const) {
    const value = props[key];
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      issues.push({
        path: `props.${key}`,
        code: "CAPTION_BURNIN_INVALID",
        message: `props.${key} must be a positive finite number, got ${String(value)}`,
      });
    }
  }
  const cues = props["cues"];
  if (!Array.isArray(cues)) {
    issues.push({
      path: "props.cues",
      code: "CAPTION_BURNIN_INVALID",
      message: "props.cues must be an array",
    });
    return { valid: false, issues };
  }
  const ranges: Array<{ start: number; end: number }> = [];
  cues.forEach((cue, index) => {
    const path = `props.cues[${index}]`;
    if (!isRecord(cue)) {
      issues.push({ path, code: "CAPTION_BURNIN_INVALID", message: `${path} must be an object` });
      return;
    }
    const start = cue["startFrame"];
    const end = cue["endFrame"];
    if (!isFrame(start) || !isFrame(end) || end <= start) {
      issues.push({
        path,
        code: "CAPTION_BURNIN_INVALID",
        message: `${path} must have an integer half-open frame range end > start`,
      });
      return;
    }
    const text = cue["text"];
    if (typeof text !== "string" || text.trim().length === 0) {
      issues.push({
        path: `${path}.text`,
        code: "CAPTION_BURNIN_INVALID",
        message: `${path}.text must be a non-empty string`,
      });
      return;
    }
    ranges.push({ start, end });
  });
  const ordered = [...ranges].sort((a, b) => a.start - b.start);
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1] as { start: number; end: number };
    const current = ordered[index] as { start: number; end: number };
    if (current.start < previous.end) {
      issues.push({
        path: "props.cues",
        code: "CAPTION_BURNIN_OVERLAP",
        message: `cue at frame ${current.start} overlaps the previous cue [${previous.start}, ${previous.end})`,
      });
    }
  }
  return { valid: issues.length === 0, issues };
}

/**
 * Returns the cue active at `frame` (a half-open `[startFrame, endFrame)` test),
 * or `null` outside every cue. Pure: the selection depends only on the frame.
 */
export function selectActiveCue(
  cues: readonly CaptionBurnInCue[],
  frame: number,
): CaptionBurnInCue | null {
  for (const cue of cues) {
    if (frame >= cue.startFrame && frame < cue.endFrame) {
      return cue;
    }
  }
  return null;
}
