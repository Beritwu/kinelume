// FP42-skill-diagram-chart-provisional (S3) — schema-drift, check-id and
// boundary check for the diagram/chart Skill knowledge document.
//
// Node document docs/construction/VM-FACTORY-001/FP42-skill-diagram-chart-provisional.md
// §9/§10: the Skill must be checked against the real schemas and the real
// verifier check registry so drift and an out-of-registry reference fail a test.
// This module reads the Skill knowledge document
// `docs/skills/diagram-chart/SKILL.md`, extracts the machine-readable
// `skill-front-matter`, `skill-limit-claims` and `skill-check-claims` blocks and
// the worked example parameter files, and compares them with the authoritative
// sources:
//
//   * the frozen 9-tool surface `listTools()` (apps/mcp-server/src/tools);
//   * the real FP37 content-component ids and parameter schema
//     (`CONTENT_COMPONENT_IDS` / `CONTENT_COMPONENT_PARAMETERS`) and the named
//     caps (`CONTENT_MAX_*`) exported by `@motion/core`;
//   * the real content-component validator `validateContentComponentParams`;
//   * the registered verifier check ids (`FAIL_CLOSED_CHECK_IDS`,
//     `KNOWN_ADVISORY_CHECK_IDS`, `CAPTION_DELIVERY_CHECK_IDS`) exported by
//     `@motion/verifier`.
//
// Placement note (node §7): the check lives under `apps/mcp-server/src/skills/`
// because it must import the authoritative `listTools()` that only the app owns;
// a `packages/*` location would require an illegal `packages -> apps` dependency.
// It is not re-exported from the package root, so it adds no production surface.
//
// The generic Skill-document parsing/comparison helpers are shared with the FP40
// code-walkthrough Skill check (`./code-walkthrough-skill.js`); only the
// diagram-specific pieces (directory, limit constants, the check-claims block and
// the aggregate candidate) live here.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  CONTENT_MAX_DIMENSION,
  CONTENT_MAX_EDGES,
  CONTENT_MAX_NODES,
  CONTENT_MAX_POINTS_PER_SERIES,
  CONTENT_MAX_SERIES,
  CONTENT_COMPONENT_IDS,
  CONTENT_COMPONENT_PARAMETERS,
  type ContentComponentParameter,
} from "@motion/core";
import {
  CAPTION_DELIVERY_CHECK_IDS,
  FAIL_CLOSED_CHECK_IDS,
  KNOWN_ADVISORY_CHECK_IDS,
} from "@motion/verifier";

import { listTools } from "../tools/index.js";
import {
  SKILL_ALLOWED_FENCE_INFOS,
  checkNoExecutableFences,
  compareSkillFrontMatter,
  compareSkillLimitClaims,
  compareSkillNamedTokens,
  extractFencedBlocks,
  parseSkillExamples,
  parseSkillFrontMatter,
  parseSkillLimitClaims,
  realErrorCodesForSkillScan,
  validateSkillExamples,
  type SkillExample,
  type SkillFrontMatter,
} from "./code-walkthrough-skill.js";

/** The default diagram/chart Skill directory, resolved from this module. */
export function defaultDiagramSkillDirectory(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, "..", "..", "..", "..", "docs", "skills", "diagram-chart");
}

/**
 * The named limit constants this Skill may cite, with their real values. Wider
 * than the FP40 set: an S3 figure is bounded by the series/node/edge caps and the
 * output-plane dimension, not by the terminal entries the code Skill cites.
 */
export const DIAGRAM_SKILL_LIMIT_CONSTANTS: Readonly<Record<string, number>> = Object.freeze({
  CONTENT_MAX_DIMENSION,
  CONTENT_MAX_SERIES,
  CONTENT_MAX_POINTS_PER_SERIES,
  CONTENT_MAX_NODES,
  CONTENT_MAX_EDGES,
});

/** The fence info strings a model-facing diagram/chart Skill may use. */
export const DIAGRAM_SKILL_ALLOWED_FENCE_INFOS: readonly string[] = Object.freeze([
  ...SKILL_ALLOWED_FENCE_INFOS,
  "skill-check-claims",
]);

/** A claim that the Skill relies on one registered Verifier check id. */
export interface SkillCheckClaim {
  readonly checkId: string;
  readonly purpose: string;
}

/** The union of every registered Verifier check id this Skill may cite. */
export function realVerifierCheckIds(): readonly string[] {
  const all = new Set<string>();
  for (const id of FAIL_CLOSED_CHECK_IDS) all.add(id);
  for (const id of KNOWN_ADVISORY_CHECK_IDS) all.add(id);
  for (const id of CAPTION_DELIVERY_CHECK_IDS) all.add(id);
  return [...all];
}

/** Parse every `skill-check-claims` entry (a JSON array) across the document. */
export function parseSkillCheckClaims(text: string): readonly SkillCheckClaim[] {
  const claims: SkillCheckClaim[] = [];
  for (const block of extractFencedBlocks(text)) {
    if (block.info !== "skill-check-claims") {
      continue;
    }
    const parsed = JSON.parse(block.body) as unknown;
    if (!Array.isArray(parsed)) {
      throw new Error("skill-check-claims block is not a JSON array");
    }
    for (const raw of parsed) {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        throw new Error("skill-check-claims entry is not an object");
      }
      const record = raw as Record<string, unknown>;
      const checkId = record["checkId"];
      const purpose = record["purpose"];
      if (typeof checkId !== "string" || checkId.length === 0) {
        throw new Error("a check claim needs a non-empty string checkId");
      }
      if (typeof purpose !== "string" || purpose.length === 0) {
        throw new Error("a check claim needs a non-empty string purpose");
      }
      claims.push({ checkId, purpose });
    }
  }
  if (claims.length === 0) {
    throw new Error("no skill-check-claims block found in the Skill document");
  }
  return claims;
}

/**
 * Compare the Skill's check claims with the registered verifier check ids. Pure;
 * returns a list of mismatch strings.
 */
export function compareSkillCheckClaims(
  claims: readonly SkillCheckClaim[],
  realCheckIds: readonly string[] = realVerifierCheckIds(),
): readonly string[] {
  const mismatches: string[] = [];
  for (const claim of claims) {
    if (!realCheckIds.includes(claim.checkId)) {
      mismatches.push(`check claim cites an unregistered Verifier check id "${claim.checkId}"`);
    }
  }
  return mismatches;
}

/** Options for {@link diagramChartSkillMatchesSchemas}. */
export interface DiagramSkillMatchOptions {
  readonly skillDir?: string;
  /** The real frozen tool names (default: `listTools()`). */
  readonly realTools?: readonly string[];
  /** The real content-component ids (default: `CONTENT_COMPONENT_IDS`). */
  readonly realComponents?: readonly string[];
  /** The real content-component parameter schema. */
  readonly parameters?: Readonly<Record<string, readonly ContentComponentParameter[]>>;
  /** The real named caps. */
  readonly limitConstants?: Readonly<Record<string, number>>;
  /** The real registered verifier check ids. */
  readonly realCheckIds?: readonly string[];
  /** The allowlist of fence info strings. */
  readonly allowedFenceInfos?: readonly string[];
  /** Snake-case tokens that are not tools (the real error codes). */
  readonly nonToolTokens?: readonly string[];
  /** Override the front matter (a negative test injects a nonexistent tool). */
  readonly frontMatter?: SkillFrontMatter;
  /** Override the worked examples (a negative test injects an invalid one). */
  readonly examples?: readonly SkillExample[];
  /** Override the check claims (a negative test injects a nonexistent check id). */
  readonly checkClaims?: readonly SkillCheckClaim[];
}

/** The structured report returned by {@link diagramChartSkillMatchesSchemas}. */
export interface DiagramSkillMatchReport {
  readonly ok: boolean;
  readonly mismatches: readonly string[];
  readonly frontMatter: SkillFrontMatter;
  readonly tools: readonly string[];
  readonly components: readonly string[];
  readonly examples: readonly string[];
  readonly checkClaims: readonly SkillCheckClaim[];
}

/**
 * The node §9/§10 check: does the Skill's named surface, limit claims, check
 * claims, worked examples and fence discipline match the real schemas? Returns
 * `{ ok, mismatches }` — never throws on a mismatch.
 */
export function diagramChartSkillMatchesSchemas(
  options: DiagramSkillMatchOptions = {},
): DiagramSkillMatchReport {
  const skillDir = options.skillDir ?? defaultDiagramSkillDirectory();
  const realTools = options.realTools ?? listTools().map((tool) => tool.name);
  const realComponents = options.realComponents ?? [...CONTENT_COMPONENT_IDS];
  const parameters = options.parameters ?? CONTENT_COMPONENT_PARAMETERS;
  const limitConstants = options.limitConstants ?? DIAGRAM_SKILL_LIMIT_CONSTANTS;
  const realCheckIds = options.realCheckIds ?? realVerifierCheckIds();
  const allowedFenceInfos = options.allowedFenceInfos ?? DIAGRAM_SKILL_ALLOWED_FENCE_INFOS;
  const nonToolTokens = options.nonToolTokens ?? realErrorCodesForSkillScan();

  const text = readFileSync(join(skillDir, "SKILL.md"), "utf8");
  const frontMatter = options.frontMatter ?? parseSkillFrontMatter(text);
  const examples = options.examples ?? parseSkillExamples(skillDir);
  const checkClaims = options.checkClaims ?? parseSkillCheckClaims(text);

  const mismatches: string[] = [
    ...compareSkillFrontMatter(frontMatter, realTools, realComponents),
    ...compareSkillNamedTokens(text, realTools, realComponents, nonToolTokens),
    ...compareSkillLimitClaims(parseSkillLimitClaims(text), parameters, limitConstants),
    ...compareSkillCheckClaims(checkClaims, realCheckIds),
    ...validateSkillExamples(examples),
    ...checkNoExecutableFences(text, allowedFenceInfos),
  ];

  return {
    ok: mismatches.length === 0,
    mismatches,
    frontMatter,
    tools: [...frontMatter.requiredTools],
    components: [...frontMatter.requiredComponents],
    examples: examples.map((example) => example.file),
    checkClaims: [...checkClaims],
  };
}
