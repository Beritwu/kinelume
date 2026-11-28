// FP40-skill-code-walkthrough-provisional (S1) — Skill schema-drift tests (node §10).
//
// Covers the node §10 requirements:
//   1. all worked example parameters validate against the real FP37 schemas;
//   2. every tool and component named exists in the registry;
//   3. a Skill claim about a limit matches the schema value (and a drifted claim fails);
//   4. no executable code block is offered to the model;
//   5. an example with an invalid parameter in a test copy fails validation;
//   6. a Skill reference to a nonexistent tool makes the check fail.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { CONTENT_COMPONENT_IDS, CONTENT_COMPONENT_PARAMETERS } from "@motion/core";

import {
  checkNoExecutableFences,
  codeWalkthroughSkillMatchesSchemas,
  compareSkillFrontMatter,
  compareSkillLimitClaims,
  compareSkillNamedTokens,
  defaultSkillDirectory,
  extractFencedBlocks,
  parseSkillExamples,
  parseSkillFrontMatter,
  parseSkillLimitClaims,
  realErrorCodesForSkillScan,
  validateSkillExamples,
  type SkillExample,
  type SkillFrontMatter,
} from "./code-walkthrough-skill.js";

const skillDir = defaultSkillDirectory();
const skillText = (): string => readFileSync(join(skillDir, "SKILL.md"), "utf8");
const realTools = ["create_shot", "update_shot", "list_shots", "set_time", "camera_move", "transition", "find_recipe", "validate", "render"];

describe("FP40 code-walkthrough Skill check", () => {
  it("passes against the real FP37 schemas and the frozen tool surface", () => {
    const report = codeWalkthroughSkillMatchesSchemas();
    expect(report.mismatches, JSON.stringify(report.mismatches, null, 2)).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it("names only registered tools and components (front matter + prose)", () => {
    const report = codeWalkthroughSkillMatchesSchemas();
    for (const tool of report.tools) {
      expect(realTools).toContain(tool);
    }
    expect([...report.components].sort()).toEqual(["content.code", "content.terminal"]);
    expect(
      compareSkillNamedTokens(skillText(), realTools, [...CONTENT_COMPONENT_IDS], realErrorCodesForSkillScan()),
    ).toEqual([]);
  });

  it("declares the S1 partition and only the two S1 components", () => {
    const frontMatter = parseSkillFrontMatter(skillText());
    expect(frontMatter.id).toBe("code-walkthrough");
    expect(frontMatter.partition).toBe("S1");
    expect(frontMatter.requiredComponents).toEqual(["content.code", "content.terminal"]);
  });

  it("validates every worked example against the real FP37 schema", () => {
    const examples = parseSkillExamples(skillDir);
    expect(examples.map((example) => example.file)).toEqual([
      "code-diff.json",
      "code-typing.json",
      "terminal-replay.json",
    ]);
    expect(validateSkillExamples(examples)).toEqual([]);
    const report = codeWalkthroughSkillMatchesSchemas();
    expect(report.examples).toHaveLength(3);
  });

  it("every limit claim matches the schema value or the named constant", () => {
    const claims = parseSkillLimitClaims(skillText());
    expect(claims.length).toBeGreaterThan(0);
    expect(compareSkillLimitClaims(claims)).toEqual([]);
    // the check is not vacuous: it covers both claim kinds
    expect(claims.some((claim) => claim.kind === "param")).toBe(true);
    expect(claims.some((claim) => claim.kind === "constant")).toBe(true);
  });

  it("offers no executable code block to the model (data fences only)", () => {
    const text = skillText();
    expect(checkNoExecutableFences(text)).toEqual([]);
    const infos = extractFencedBlocks(text).map((block) => block.info);
    expect(infos).toContain("skill-front-matter");
    expect(infos).toContain("skill-limit-claims");
    expect(infos).not.toContain("bash");
  });

  // ---- negative paths (each mutates one input; the same code path fails) ----

  it("fail: a limit claim that drifts from the schema", () => {
    const drifted = {
      ...CONTENT_COMPONENT_PARAMETERS,
      "content.code": CONTENT_COMPONENT_PARAMETERS["content.code"].map((parameter) =>
        parameter.name === "typingRate" ? { ...parameter, maximum: 199 } : parameter,
      ),
    };
    const mismatches = compareSkillLimitClaims(parseSkillLimitClaims(skillText()), drifted);
    expect(mismatches.join("\n")).toContain("content.code.typingRate.maximum");
  });

  it("fail: a nonexistent tool in the front matter", () => {
    const frontMatter: SkillFrontMatter = {
      ...parseSkillFrontMatter(skillText()),
      requiredTools: [...parseSkillFrontMatter(skillText()).requiredTools, "remove_shot"],
    };
    const mismatches = compareSkillFrontMatter(frontMatter, realTools, [...CONTENT_COMPONENT_IDS]);
    expect(mismatches.join("\n")).toContain("remove_shot");
    const report = codeWalkthroughSkillMatchesSchemas({ frontMatter, realTools });
    expect(report.ok).toBe(false);
    expect(report.mismatches.join("\n")).toContain("remove_shot");
  });

  it("fail: a nonexistent tool named in the prose", () => {
    const mismatches = compareSkillNamedTokens(
      skillText() + "\nCall `write_file` to save the snippet.\n",
      realTools,
      [...CONTENT_COMPONENT_IDS],
      realErrorCodesForSkillScan(),
    );
    expect(mismatches.join("\n")).toContain("write_file");
  });

  it("fail: an example with an invalid parameter in a test copy", () => {
    const invalid: SkillExample = {
      file: "injected.json",
      component: "content.code",
      params: { width: 320, height: 240, source: "x = 1", language: "brainfuck" },
    };
    const report = codeWalkthroughSkillMatchesSchemas({ examples: [invalid] });
    expect(report.ok).toBe(false);
    expect(report.mismatches.join("\n")).toContain("CONTENT_PARAM_UNKNOWN_LANGUAGE");
  });

  it("fail: an example that smuggles a path into a CAS field", () => {
    const invalid: SkillExample = {
      file: "injected-image.json",
      component: "content.image",
      params: { width: 320, height: 240, assetHash: "../secret.png" },
    };
    const report = codeWalkthroughSkillMatchesSchemas({ examples: [invalid] });
    expect(report.ok).toBe(false);
    expect(report.mismatches.join("\n")).toContain("CONTENT_PARAM_PATH");
  });

  it("fail: an executable fence offered to the model", () => {
    const offenders = checkNoExecutableFences(`${skillText()}\n\`\`\`bash\nrm -rf /\n\`\`\`\n`);
    expect(offenders.join("\n")).toContain("bash");
  });

  it("fail: a missing front-matter block is refused", () => {
    expect(() => parseSkillFrontMatter("# no front matter here\n")).toThrow(
      /skill-front-matter/,
    );
  });
});
