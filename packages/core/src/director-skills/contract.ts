// M7-01 — the six global director skills (`S-01..S-06`).
//
// Each skill is a structured, versioned, pure-data pack. `toLibrarySkillPayload`
// produces a `kind: "skill"` Library V2 payload so the pack can travel through
// the same immutable library pipeline as recipes, style-packs and media.

import type { LibraryPayloadV2 } from "../library/contract.js";

export const DIRECTOR_SKILL_STAGES = [
  "storyboard",
  "asset-route",
  "motion",
  "ui-dp",
  "voice",
  "critic",
] as const;

export type DirectorSkillStage = (typeof DIRECTOR_SKILL_STAGES)[number];

export const DIRECTOR_SKILL_CODES = ["S-01", "S-02", "S-03", "S-04", "S-05", "S-06"] as const;

export type DirectorSkillCode = (typeof DIRECTOR_SKILL_CODES)[number];

/** One imperative rule the model must follow inside this stage. */
export interface DirectorSkillRule {
  readonly id: string;
  readonly rule: string;
  readonly rationale?: string;
}

/** One anti-slop check the visual critic (or the author) must run. */
export interface DirectorSkillAntiSlopCheck {
  readonly id: string;
  readonly check: string;
  readonly failWhen: string;
}

/** One numeric budget. `value` stays explicit so the prompt can quote it. */
export interface DirectorNumericBudget {
  readonly key: string;
  readonly value: number;
  readonly unit: string;
  readonly description: string;
}

/** Stable pure-data content of a `kind: "skill"` Library V2 package. */
export type DirectorSkillLibraryContent = {
  readonly kind: "skill";
  readonly skillCode: DirectorSkillCode;
  readonly stage: DirectorSkillStage;
  readonly version: string;
  readonly title: string;
  readonly summary: string;
  readonly rules: readonly DirectorSkillRule[];
  readonly antiSlopChecks: readonly DirectorSkillAntiSlopCheck[];
  readonly numericBudgets: readonly DirectorNumericBudget[];
};

export interface DirectorSkill {
  readonly id: string;
  readonly code: DirectorSkillCode;
  readonly stage: DirectorSkillStage;
  readonly version: string;
  readonly title: string;
  readonly summary: string;
  readonly rules: readonly DirectorSkillRule[];
  readonly antiSlopChecks: readonly DirectorSkillAntiSlopCheck[];
  readonly numericBudgets: readonly DirectorNumericBudget[];
  /** Build a publishable `kind: "skill"` Library V2 payload for this skill. */
  toLibrarySkillPayload(): LibraryPayloadV2;
}

export interface DirectorPromptContextOptions {
  /** Include anti-slop checks (default `true`). */
  readonly includeAntiSlop?: boolean;
  /** Include numeric budgets (default `true`). */
  readonly includeNumericBudgets?: boolean;
}

export const DIRECTOR_SKILL_ERROR_CODES = [
  "DIRECTOR_SKILL_UNKNOWN_STAGE",
  "DIRECTOR_SKILL_UNKNOWN_CODE",
] as const;

export type DirectorSkillErrorCode = (typeof DIRECTOR_SKILL_ERROR_CODES)[number];

export class DirectorSkillError extends Error {
  readonly code: DirectorSkillErrorCode;

  constructor(code: DirectorSkillErrorCode, message: string) {
    super(message);
    this.name = "DirectorSkillError";
    this.code = code;
  }
}
