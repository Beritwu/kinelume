// FP40-skill-code-walkthrough-provisional (S1) — schema-drift and boundary
// check for the code-walkthrough Skill knowledge document.
//
// Node document docs/construction/VM-FACTORY-001/FP40-skill-code-walkthrough-provisional.md
// §9/§10: the Skill must be checked against the real schemas so drift and an
// out-of-registry reference fail a test. This module reads the Skill knowledge
// document `docs/skills/code-walkthrough/SKILL.md`, extracts the machine-readable
// `skill-front-matter` and `skill-limit-claims` blocks and the worked example
// parameter files, and compares them with the authoritative sources:
//
//   * the frozen 9-tool surface `listTools()` (apps/mcp-server/src/tools);
//   * the real FP37 content-component ids and parameter schema
//     (`CONTENT_COMPONENT_IDS` / `CONTENT_COMPONENT_PARAMETERS`) and the named
//     caps (`CONTENT_MAX_*`) exported by `@motion/core`;
//   * the real content-component validator `validateContentComponentParams`.
//
// Placement note (node §7): the check lives under `apps/mcp-server/src/skills/`
// because it must import the authoritative `listTools()` that only the app owns;
// a `packages/*` location would require an illegal `packages -> apps` dependency.
// It is not re-exported from the package root, so it adds no production surface.
//
// The comparators are pure over their inputs (every precondition is passed in or
// read from disk), so the negative tests exercise the exact same code path as the
// positive check.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  CONTENT_COMPONENT_IDS,
  CONTENT_COMPONENT_PARAMETERS,
  CONTENT_MAX_TERMINAL_ENTRIES,
  CONTENT_MAX_TEXT_LENGTH,
  validateContentComponentParams,
  type ContentComponentParameter,
} from "@motion/core";

import { listTools } from "../tools/index.js";
import { realErrorCodeVocabularies } from "../handbook/handbook-matches-schemas.js";

/**
 * The real tool-returnable error codes. Several are `snake_case` (for example
 * `validation_failed`), the same shape as a tool name, so the prose scan must
 * not mistake a documented error code for a tool reference.
 */
export function realErrorCodesForSkillScan(): readonly string[] {
  return realErrorCodeVocabularies().flatMap((vocabulary) => [...vocabulary.codes]);
}

/** The machine-readable front matter of the Skill (`skill-front-matter`). */
export interface SkillFrontMatter {
  readonly id: string;
  readonly partition: string;
  readonly title: string;
  readonly requiredTools: readonly string[];
  readonly requiredComponents: readonly string[];
}

/** A numeric field of a content-component parameter a claim can target. */
export type SkillClaimField = "minimum" | "maximum" | "maxLength" | "default";

/** A claim about one field of a content-component parameter. */
export interface SkillParamClaim {
  readonly kind: "param";
  readonly component: string;
  readonly param: string;
  readonly field: SkillClaimField;
  readonly value: number | string | boolean;
}

/** A claim about a named exported cap constant. */
export interface SkillConstantClaim {
  readonly kind: "constant";
  readonly constant: string;
  readonly value: number;
}

/** One machine-checkable limit claim (`skill-limit-claims`). */
export type SkillLimitClaim = SkillParamClaim | SkillConstantClaim;

/** One worked example parameter file (`examples/<name>.json`). */
export interface SkillExample {
  readonly file: string;
  readonly component: string;
  readonly params: Record<string, unknown>;
}

/** The named limit constants the Skill may cite, with their real values. */
export const SKILL_LIMIT_CONSTANTS: Readonly<Record<string, number>> = Object.freeze({
  CONTENT_MAX_TEXT_LENGTH,
  CONTENT_MAX_TERMINAL_ENTRIES,
});

/** The only fence info strings a model-facing Skill data document may use. */
export const SKILL_ALLOWED_FENCE_INFOS: readonly string[] = Object.freeze([
  "skill-front-matter",
  "skill-limit-claims",
  "text",
]);

const CLAIM_FIELDS: readonly SkillClaimField[] = ["minimum", "maximum", "maxLength", "default"];

/** The default Skill directory, resolved from this module's location. */
export function defaultSkillDirectory(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, "..", "..", "..", "..", "docs", "skills", "code-walkthrough");
}

/** A parsed fenced code block: its info string and its raw body. */
export interface FencedBlock {
  readonly info: string;
  readonly body: string;
}

/** Extract every fenced block (```info\nbody```) from a markdown document. */
export function extractFencedBlocks(text: string): readonly FencedBlock[] {
  const pattern = /```([^\r\n`]*)\r?\n([\s\S]*?)```/g;
  const blocks: FencedBlock[] = [];
  let match = pattern.exec(text);
  while (match !== null) {
    blocks.push({ info: (match[1] ?? "").trim(), body: match[2] ?? "" });
    match = pattern.exec(text);
  }
  return blocks;
}

function firstBlockBody(text: string, info: string): string | undefined {
  for (const block of extractFencedBlocks(text)) {
    if (block.info === info) {
      return block.body;
    }
  }
  return undefined;
}

function asStringArray(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      return undefined;
    }
    out.push(item);
  }
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parse the single `skill-front-matter` block into a {@link SkillFrontMatter}. */
export function parseSkillFrontMatter(text: string): SkillFrontMatter {
  const body = firstBlockBody(text, "skill-front-matter");
  if (body === undefined) {
    throw new Error("no skill-front-matter block found in the Skill document");
  }
  const parsed = JSON.parse(body) as unknown;
  if (!isRecord(parsed)) {
    throw new Error("skill-front-matter block is not a JSON object");
  }
  const id = parsed["id"];
  const partition = parsed["partition"];
  const title = parsed["title"];
  const requiredTools = asStringArray(parsed["requiredTools"]);
  const requiredComponents = asStringArray(parsed["requiredComponents"]);
  if (typeof id !== "string" || id.length === 0) {
    throw new Error("skill-front-matter is missing a string id");
  }
  if (typeof partition !== "string" || partition.length === 0) {
    throw new Error("skill-front-matter is missing a string partition");
  }
  if (typeof title !== "string" || title.length === 0) {
    throw new Error("skill-front-matter is missing a string title");
  }
  if (requiredTools === undefined) {
    throw new Error("skill-front-matter is missing a requiredTools string array");
  }
  if (requiredComponents === undefined) {
    throw new Error("skill-front-matter is missing a requiredComponents string array");
  }
  return { id, partition, title, requiredTools, requiredComponents };
}

function parseClaim(raw: unknown): SkillLimitClaim {
  if (!isRecord(raw)) {
    throw new Error("skill-limit-claims entry is not an object");
  }
  const kind = raw["kind"];
  const value = raw["value"];
  if (kind === "constant") {
    const constant = raw["constant"];
    if (typeof constant !== "string" || typeof value !== "number") {
      throw new Error("a constant claim needs a string constant and a number value");
    }
    return { kind: "constant", constant, value };
  }
  if (kind === "param") {
    const component = raw["component"];
    const param = raw["param"];
    const field = raw["field"];
    if (typeof component !== "string" || typeof param !== "string") {
      throw new Error("a param claim needs a string component and param");
    }
    if (typeof field !== "string" || !CLAIM_FIELDS.includes(field as SkillClaimField)) {
      throw new Error(`a param claim field must be one of ${CLAIM_FIELDS.join(" | ")}`);
    }
    if (typeof value !== "number" && typeof value !== "string" && typeof value !== "boolean") {
      throw new Error("a param claim value must be a number, string or boolean");
    }
    return { kind: "param", component, param, field: field as SkillClaimField, value };
  }
  throw new Error("skill-limit-claims entry must have kind 'param' or 'constant'");
}

/** Parse every `skill-limit-claims` entry (a JSON array) across the document. */
export function parseSkillLimitClaims(text: string): readonly SkillLimitClaim[] {
  const claims: SkillLimitClaim[] = [];
  for (const block of extractFencedBlocks(text)) {
    if (block.info !== "skill-limit-claims") {
      continue;
    }
    const parsed = JSON.parse(block.body) as unknown;
    if (!Array.isArray(parsed)) {
      throw new Error("skill-limit-claims block is not a JSON array");
    }
    for (const entry of parsed) {
      claims.push(parseClaim(entry));
    }
  }
  if (claims.length === 0) {
    throw new Error("no skill-limit-claims block found in the Skill document");
  }
  return claims;
}

/**
 * Read and parse the worked example parameter files in `<skillDir>/examples/`.
 * Deterministic: the files are returned in sorted order.
 */
export function parseSkillExamples(skillDir: string): readonly SkillExample[] {
  const examplesDir = join(skillDir, "examples");
  const files = readdirSync(examplesDir)
    .filter((name) => name.endsWith(".json"))
    .sort();
  const examples: SkillExample[] = [];
  for (const name of files) {
    const parsed = JSON.parse(readFileSync(join(examplesDir, name), "utf8")) as unknown;
    if (!isRecord(parsed)) {
      throw new Error(`example ${name} is not a JSON object`);
    }
    const component = parsed["component"];
    const params = parsed["params"];
    if (typeof component !== "string" || !isRecord(params)) {
      throw new Error(`example ${name} must carry a string component and an object params`);
    }
    examples.push({ file: name, component, params });
  }
  return examples;
}

/**
 * Compare the named tools and components in the front matter with the real
 * registry. Pure; returns a list of mismatch strings.
 */
export function compareSkillFrontMatter(
  frontMatter: SkillFrontMatter,
  realTools: readonly string[],
  realComponents: readonly string[],
): readonly string[] {
  const mismatches: string[] = [];
  for (const tool of frontMatter.requiredTools) {
    if (!realTools.includes(tool)) {
      mismatches.push(`required tool "${tool}" is not in the frozen tool list`);
    }
  }
  for (const component of frontMatter.requiredComponents) {
    if (!realComponents.includes(component)) {
      mismatches.push(`required component "${component}" is not a registered content component`);
    }
  }
  return mismatches;
}

const TOOL_TOKEN = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;
const COMPONENT_TOKEN = /content\.[a-z][a-z0-9-]*/g;
const INLINE_CODE = /`([^`\n]+)`/g;

/**
 * Scan the Skill prose for a tool-shaped backticked token (`snake_case`) or a
 * `content.<name>` token that is absent from the registry. This catches a
 * Skill that *names* a nonexistent tool or component in its instructions, not
 * only in its front matter.
 */
export function compareSkillNamedTokens(
  text: string,
  realTools: readonly string[],
  realComponents: readonly string[],
  nonToolTokens: readonly string[] = [],
): readonly string[] {
  const mismatches: string[] = [];
  const seenTools = new Set<string>();
  for (const match of text.matchAll(INLINE_CODE)) {
    const token = (match[1] ?? "").trim();
    if (
      TOOL_TOKEN.test(token) &&
      !realTools.includes(token) &&
      !nonToolTokens.includes(token) &&
      !seenTools.has(token)
    ) {
      seenTools.add(token);
      mismatches.push(`named token "${token}" looks like a tool but is not in the frozen tool list`);
    }
  }
  const seenComponents = new Set<string>();
  for (const match of text.matchAll(COMPONENT_TOKEN)) {
    const token = match[0];
    if (!realComponents.includes(token) && !seenComponents.has(token)) {
      seenComponents.add(token);
      mismatches.push(`named token "${token}" is not a registered content component`);
    }
  }
  return mismatches;
}

function paramValue(
  parameter: ContentComponentParameter,
  field: SkillClaimField,
): number | string | boolean | undefined {
  switch (field) {
    case "minimum":
      return parameter.minimum;
    case "maximum":
      return parameter.maximum;
    case "maxLength":
      return parameter.maxLength;
    case "default":
      return parameter.default;
  }
}

/**
 * Compare the Skill's limit claims with the real content-component schema and
 * the named caps. Pure; returns a list of mismatch strings.
 */
export function compareSkillLimitClaims(
  claims: readonly SkillLimitClaim[],
  parameters: Readonly<Record<string, readonly ContentComponentParameter[]>> = CONTENT_COMPONENT_PARAMETERS,
  constants: Readonly<Record<string, number>> = SKILL_LIMIT_CONSTANTS,
): readonly string[] {
  const mismatches: string[] = [];
  for (const claim of claims) {
    if (claim.kind === "constant") {
      const actual = constants[claim.constant];
      if (actual === undefined) {
        mismatches.push(`claim cites an unknown constant "${claim.constant}"`);
      } else if (actual !== claim.value) {
        mismatches.push(
          `claim ${claim.constant} = ${String(claim.value)} but the real constant is ${actual}`,
        );
      }
      continue;
    }
    const schema = parameters[claim.component];
    if (schema === undefined) {
      mismatches.push(`claim cites an unknown component "${claim.component}"`);
      continue;
    }
    const parameter = schema.find((candidate) => candidate.name === claim.param);
    if (parameter === undefined) {
      mismatches.push(`claim cites an unknown parameter "${claim.component}.${claim.param}"`);
      continue;
    }
    const actual = paramValue(parameter, claim.field);
    if (actual !== claim.value) {
      mismatches.push(
        `claim ${claim.component}.${claim.param}.${claim.field} = ${String(claim.value)} but the schema has ${String(actual)}`,
      );
    }
  }
  return mismatches;
}

/** Validate every worked example against the real FP37 schema. */
export function validateSkillExamples(
  examples: readonly SkillExample[],
): readonly string[] {
  const mismatches: string[] = [];
  for (const example of examples) {
    const result = validateContentComponentParams(example.component, example.params);
    if (!result.valid) {
      const detail = result.issues.map((issue) => `${issue.code} at ${issue.path}`).join("; ");
      mismatches.push(`example ${example.file}: ${detail}`);
    }
  }
  return mismatches;
}

/** A fence info string not in the allowlist: a block a model could mistake for code. */
export function checkNoExecutableFences(
  text: string,
  allowed: readonly string[] = SKILL_ALLOWED_FENCE_INFOS,
): readonly string[] {
  const offenders: string[] = [];
  for (const block of extractFencedBlocks(text)) {
    if (!allowed.includes(block.info)) {
      offenders.push(
        `fenced block with info string "${block.info}" is not in the data allowlist [${allowed.join(", ")}]`,
      );
    }
  }
  return offenders;
}

/** Options for {@link codeWalkthroughSkillMatchesSchemas}. */
export interface SkillMatchOptions {
  readonly skillDir?: string;
  /** The real frozen tool names (default: `listTools()`). */
  readonly realTools?: readonly string[];
  /** The real content-component ids (default: `CONTENT_COMPONENT_IDS`). */
  readonly realComponents?: readonly string[];
  /** The real content-component parameter schema. */
  readonly parameters?: Readonly<Record<string, readonly ContentComponentParameter[]>>;
  /** The real named caps. */
  readonly limitConstants?: Readonly<Record<string, number>>;
  /** The allowlist of fence info strings. */
  readonly allowedFenceInfos?: readonly string[];
  /** Snake-case tokens that are not tools (the real error codes). */
  readonly nonToolTokens?: readonly string[];
  /** Override the front matter (a negative test injects a nonexistent tool). */
  readonly frontMatter?: SkillFrontMatter;
  /** Override the worked examples (a negative test injects an invalid one). */
  readonly examples?: readonly SkillExample[];
}

/** The structured report returned by {@link codeWalkthroughSkillMatchesSchemas}. */
export interface SkillMatchReport {
  readonly ok: boolean;
  readonly mismatches: readonly string[];
  readonly frontMatter: SkillFrontMatter;
  readonly tools: readonly string[];
  readonly components: readonly string[];
  readonly examples: readonly string[];
}

/**
 * The node §9/§10 check: does the Skill's named surface, limit claims, worked
 * examples and fence discipline match the real schemas? Returns
 * `{ ok, mismatches }` — never throws on a mismatch.
 */
export function codeWalkthroughSkillMatchesSchemas(
  options: SkillMatchOptions = {},
): SkillMatchReport {
  const skillDir = options.skillDir ?? defaultSkillDirectory();
  const realTools = options.realTools ?? listTools().map((tool) => tool.name);
  const realComponents = options.realComponents ?? [...CONTENT_COMPONENT_IDS];
  const parameters = options.parameters ?? CONTENT_COMPONENT_PARAMETERS;
  const limitConstants = options.limitConstants ?? SKILL_LIMIT_CONSTANTS;
  const allowedFenceInfos = options.allowedFenceInfos ?? SKILL_ALLOWED_FENCE_INFOS;
  const nonToolTokens = options.nonToolTokens ?? realErrorCodesForSkillScan();

  const text = readFileSync(join(skillDir, "SKILL.md"), "utf8");
  const frontMatter = options.frontMatter ?? parseSkillFrontMatter(text);
  const examples = options.examples ?? parseSkillExamples(skillDir);

  const mismatches: string[] = [
    ...compareSkillFrontMatter(frontMatter, realTools, realComponents),
    ...compareSkillNamedTokens(text, realTools, realComponents, nonToolTokens),
    ...compareSkillLimitClaims(parseSkillLimitClaims(text), parameters, limitConstants),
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
  };
}
