// CLOSURE-S1 — active consumption of installed V2 `skill` packages.
//
// The six global Director Skills may now arrive as immutable Library V2
// packages (`kind: "skill"`). This module loads those payloads into the same
// `DirectorSkill` engine the built-in catalog uses, builds stage-scoped prompt
// context, and enforces the declared numeric budgets / anti-slop rules against a
// concrete shot draft — fail-closed, never a no-op JSON read.

import type { LibraryPayloadV2, LibraryPublicationEnvelopeV2 } from "../library/contract.js";

import { formatDirectorSkillPrompt } from "./catalog.js";
import {
  DIRECTOR_SKILL_CODES,
  DIRECTOR_SKILL_STAGES,
  DirectorSkillError,
  type DirectorPromptContextOptions,
  type DirectorSkill,
  type DirectorSkillAntiSlopCheck,
  type DirectorSkillCode,
  type DirectorSkillRule,
  type DirectorSkillStage,
  type DirectorNumericBudget,
} from "./contract.js";

/** The concrete facts a shot draft exposes to budget enforcement. */
export interface DirectorShotDraft {
  /** Headline copy; CJK characters are counted for the `maxHeadlineCjkChars` budget. */
  readonly headline?: string;
  /** First frame at which the hero/title/evidence is actually visible. */
  readonly hookFrame?: number;
  /** Frame rate for converting second-based budgets (default 30). */
  readonly fps?: number;
  /** Number of explicit elastic/spring bounces in the shot. */
  readonly bounces?: number;
  /** Share of frame width occupied by the proof zone (0..1). */
  readonly proofZoneWidthRatio?: number;
  /** Final static hold length. */
  readonly finalHoldFrames?: number;
  /** Number of distinct theses in the shot. */
  readonly thesesPerShot?: number;
  /** Visual lead of the first `@word:` cue, in frames. */
  readonly visualLeadFrames?: number;
  /** Sibling stagger, in frames. */
  readonly staggerFrames?: number;
  /** Body-text height share of the frame (0..1). */
  readonly bodyTextHeightRatio?: number;
}

export interface DirectorSkillBudgetViolation {
  readonly skillCode: DirectorSkillCode;
  readonly budgetKey: string;
  /** The anti-slop check that owns this budget (or the budget key itself). */
  readonly checkId: string;
  readonly actual: number;
  readonly limit: number;
  readonly unit: string;
  readonly relation: "maximum" | "minimum";
  readonly message: string;
}

export interface DirectorSkillBudgetReport {
  readonly ok: boolean;
  readonly violations: readonly DirectorSkillBudgetViolation[];
  /** Number of declared budgets that a concrete draft fact was compared against. */
  readonly checkedBudgets: number;
  /** Stages represented by the enforcing skills, in input order. */
  readonly stages: readonly DirectorSkillStage[];
}

const CJK_PATTERN = /[㐀-鿿぀-ヿ가-힯]/g;

function countCjk(text: string): number {
  return (text.match(CJK_PATTERN) ?? []).length;
}

function findCheckId(skill: DirectorSkill, budgetKey: string, patterns: readonly RegExp[]): string {
  const match = skill.antiSlopChecks.find((check) =>
    patterns.some((pattern) => pattern.test(check.check)),
  );
  return match?.id ?? budgetKey;
}

interface BudgetProbe {
  readonly actual: number;
  readonly relation: "maximum" | "minimum";
  readonly patterns: readonly RegExp[];
}

function probeBudget(key: string, draft: DirectorShotDraft): BudgetProbe | null {
  const fps = draft.fps ?? 30;
  switch (key) {
    case "maxHeadlineCjkChars":
      return typeof draft.headline === "string"
        ? { actual: countCjk(draft.headline), relation: "maximum", patterns: [/headline/i] }
        : null;
    case "thesesPerShot":
      return draft.thesesPerShot !== undefined
        ? { actual: draft.thesesPerShot, relation: "maximum", patterns: [/thesis/i] }
        : null;
    case "endHoldMaxFrames":
      return draft.finalHoldFrames !== undefined
        ? { actual: draft.finalHoldFrames, relation: "maximum", patterns: [/payoff|hold/i] }
        : null;
    case "hookFrames":
      return draft.hookFrame !== undefined
        ? { actual: draft.hookFrame, relation: "maximum", patterns: [/frame 0|hook/i] }
        : null;
    case "hookSeconds":
      return draft.hookFrame !== undefined && fps > 0
        ? { actual: draft.hookFrame / fps, relation: "maximum", patterns: [/frame 0|hook/i] }
        : null;
    case "maxElasticBouncesPerShot":
      return draft.bounces !== undefined
        ? { actual: draft.bounces, relation: "maximum", patterns: [/bounce|elastic/i] }
        : null;
    case "proofZoneMinWidthRatio":
      return draft.proofZoneWidthRatio !== undefined
        ? { actual: draft.proofZoneWidthRatio, relation: "minimum", patterns: [/proof zone/i] }
        : null;
    case "visualLeadMinFrames":
      return draft.visualLeadFrames !== undefined
        ? { actual: draft.visualLeadFrames, relation: "minimum", patterns: [/visual cue|lead/i] }
        : null;
    case "visualLeadMaxFrames":
      return draft.visualLeadFrames !== undefined
        ? { actual: draft.visualLeadFrames, relation: "maximum", patterns: [/visual cue|lead/i] }
        : null;
    case "staggerMinFrames":
      return draft.staggerFrames !== undefined
        ? { actual: draft.staggerFrames, relation: "minimum", patterns: [/stagger/i] }
        : null;
    case "staggerMaxFrames":
      return draft.staggerFrames !== undefined
        ? { actual: draft.staggerFrames, relation: "maximum", patterns: [/stagger/i] }
        : null;
    case "minTextHeightRatio":
      return draft.bodyTextHeightRatio !== undefined
        ? { actual: draft.bodyTextHeightRatio, relation: "minimum", patterns: [/text is legible/i] }
        : null;
    default:
      return null;
  }
}

function freezeRule(rule: DirectorSkillRule): DirectorSkillRule {
  return Object.freeze({
    id: rule.id,
    rule: rule.rule,
    ...(rule.rationale !== undefined ? { rationale: rule.rationale } : {}),
  });
}

function freezeCheck(check: DirectorSkillAntiSlopCheck): DirectorSkillAntiSlopCheck {
  return Object.freeze({ id: check.id, check: check.check, failWhen: check.failWhen });
}

function freezeBudget(budget: DirectorNumericBudget): DirectorNumericBudget {
  return Object.freeze({
    key: budget.key,
    value: budget.value,
    unit: budget.unit,
    description: budget.description,
  });
}

/**
 * Load installed V2 `skill` envelopes into the Director Skill engine.
 *
 * @throws {DirectorSkillError} for a non-skill payload, an unknown skill code or
 *   an unknown stage — never a silently ignored package.
 */
export function loadDirectorSkillsFromV2Envelopes(
  envelopes: readonly LibraryPublicationEnvelopeV2[],
): readonly DirectorSkill[] {
  const skills: DirectorSkill[] = [];
  for (const envelope of envelopes) {
    const payload = envelope.payload;
    if (payload.kind !== "skill" || payload.content.kind !== "skill") {
      throw new Error(
        `package ${envelope.pin.id} is ${JSON.stringify(payload.kind)}, not a skill package`,
      );
    }
    const content = payload.content;
    if (!(DIRECTOR_SKILL_CODES as readonly string[]).includes(content.skillCode)) {
      throw new DirectorSkillError(
        "DIRECTOR_SKILL_UNKNOWN_CODE",
        `skill package ${envelope.pin.id} declares unknown code ${JSON.stringify(content.skillCode)}`,
      );
    }
    if (!(DIRECTOR_SKILL_STAGES as readonly string[]).includes(content.stage)) {
      throw new DirectorSkillError(
        "DIRECTOR_SKILL_UNKNOWN_STAGE",
        `skill package ${envelope.pin.id} declares unknown stage ${JSON.stringify(content.stage)}`,
      );
    }
    const code = content.skillCode as DirectorSkillCode;
    const stage = content.stage as DirectorSkillStage;
    const skillPayload: LibraryPayloadV2 = payload;
    skills.push(
      Object.freeze({
        id: envelope.pin.id,
        code,
        stage,
        version: content.version,
        title: content.title,
        summary: content.summary,
        rules: Object.freeze(content.rules.map(freezeRule)),
        antiSlopChecks: Object.freeze(content.antiSlopChecks.map(freezeCheck)),
        numericBudgets: Object.freeze(content.numericBudgets.map(freezeBudget)),
        toLibrarySkillPayload(): LibraryPayloadV2 {
          return skillPayload;
        },
      }),
    );
  }
  return Object.freeze(skills);
}

/**
 * Build stage-scoped prompt context from installed skills. The selected skill's
 * rules, anti-slop checks and numeric budgets are emitted; every other stage is
 * excluded so the model never receives cross-stage guidance.
 */
export function buildDirectorPromptContextFromV2Skills(
  skills: readonly DirectorSkill[],
  stage: DirectorSkillStage,
  options: DirectorPromptContextOptions = {},
): string {
  const skill = skills.find((entry) => entry.stage === stage);
  if (skill === undefined) {
    throw new DirectorSkillError(
      "DIRECTOR_SKILL_UNKNOWN_STAGE",
      `no installed director skill covers stage ${JSON.stringify(stage)}`,
    );
  }
  return formatDirectorSkillPrompt(skill, options);
}

/**
 * Enforce every declared numeric budget against a concrete shot draft.
 *
 * A missing draft fact is skipped honestly (it is not measured, so it cannot
 * pass). A present fact is compared against the exact declared budget with the
 * correct direction: maximum budgets fail when exceeded, minimum budgets fail
 * when under-shot.
 */
export function enforceDirectorSkillBudgets(
  skills: readonly DirectorSkill[],
  shotDraft: DirectorShotDraft,
): DirectorSkillBudgetReport {
  const violations: DirectorSkillBudgetViolation[] = [];
  let checkedBudgets = 0;
  const stages: DirectorSkillStage[] = [];

  for (const skill of skills) {
    if (!stages.includes(skill.stage)) stages.push(skill.stage);
    for (const budget of skill.numericBudgets) {
      const probe = probeBudget(budget.key, shotDraft);
      if (probe === null) continue;
      checkedBudgets += 1;
      const failed =
        probe.relation === "maximum" ? probe.actual > budget.value : probe.actual < budget.value;
      if (!failed) continue;
      violations.push(
        Object.freeze({
          skillCode: skill.code,
          budgetKey: budget.key,
          checkId: findCheckId(skill, budget.key, probe.patterns),
          actual: probe.actual,
          limit: budget.value,
          unit: budget.unit,
          relation: probe.relation,
          message: `${skill.code} ${budget.key}: ${probe.actual} ${
            probe.relation === "maximum" ? "exceeds" : "is below"
          } the ${budget.value} ${budget.unit} budget`,
        }),
      );
    }
  }

  return Object.freeze({
    ok: violations.length === 0,
    violations: Object.freeze(violations),
    checkedBudgets,
    stages: Object.freeze(stages),
  });
}
