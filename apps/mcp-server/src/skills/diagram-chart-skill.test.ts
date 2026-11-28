// FP42-skill-diagram-chart-provisional (S3) — Skill schema-drift and check-id
// tests (node §10).
//
// Covers the node §10 requirements:
//   1. all worked example parameters validate against the real FP37 schemas;
//   2. every tool and component named exists in the registry;
//   3. a Skill claim about a limit matches the schema value (and a drifted claim fails);
//   4. every measurable-check claim maps to an existing Verifier check id (and an
//      unregistered check id fails);
//   5. no executable code block is offered to the model;
//   6. an example with an invalid parameter in a test copy fails validation;
//   7. a Skill reference to a nonexistent tool makes the check fail.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { CONTENT_COMPONENT_IDS, CONTENT_COMPONENT_PARAMETERS } from "@motion/core";

import {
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
import {
  DIAGRAM_SKILL_LIMIT_CONSTANTS,
  defaultDiagramSkillDirectory,
  diagramChartSkillMatchesSchemas,
  parseSkillCheckClaims,
  realVerifierCheckIds,
  type SkillCheckClaim,
} from "./diagram-chart-skill.js";

const skillDir = defaultDiagramSkillDirectory();
const skillText = (): string => readFileSync(join(skillDir, "SKILL.md"), "utf8");
const realTools = ["create_shot", "update_shot", "list_shots", "set_time", "camera_move", "transition", "find_recipe", "validate", "render"];

describe("FP42 diagram/chart Skill check", () => {
  it("passes against the real FP37 schemas and the frozen tool surface", () => {
    const report = diagramChartSkillMatchesSchemas();
    expect(report.mismatches, JSON.stringify(report.mismatches, null, 2)).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it("names only registered tools and components (front matter + prose)", () => {
    const report = diagramChartSkillMatchesSchemas();
    for (const tool of report.tools) {
      expect(realTools).toContain(tool);
    }
    expect([...report.components].sort()).toEqual(["content.architecture", "content.chart"]);
    expect(
      compareSkillNamedTokens(skillText(), realTools, [...CONTENT_COMPONENT_IDS], realErrorCodesForSkillScan()),
    ).toEqual([]);
  });

  it("declares the S3 partition and only the two S3 components", () => {
    const frontMatter = parseSkillFrontMatter(skillText());
    expect(frontMatter.id).toBe("diagram-chart");
    expect(frontMatter.partition).toBe("S3");
    expect(frontMatter.requiredComponents).toEqual(["content.chart", "content.architecture"]);
  });

  it("validates every worked example against the real FP37 schema", () => {
    const examples = parseSkillExamples(skillDir);
    expect(examples.map((example) => example.file)).toEqual([
      "architecture-diagram.json",
      "chart-bar.json",
      "chart-line.json",
    ]);
    expect(validateSkillExamples(examples)).toEqual([]);
    const report = diagramChartSkillMatchesSchemas();
    expect(report.examples).toHaveLength(3);
  });

  it("every limit claim matches the schema value or the named constant", () => {
    const claims = parseSkillLimitClaims(skillText());
    expect(claims.length).toBeGreaterThan(0);
    expect(
      compareSkillLimitClaims(claims, CONTENT_COMPONENT_PARAMETERS, DIAGRAM_SKILL_LIMIT_CONSTANTS),
    ).toEqual([]);
    // the check is not vacuous: it covers both claim kinds
    expect(claims.some((claim) => claim.kind === "param")).toBe(true);
    expect(claims.some((claim) => claim.kind === "constant")).toBe(true);
  });

  it("every measurable-check claim maps to a registered Verifier check id", () => {
    const claims = parseSkillCheckClaims(skillText());
    expect(claims.length).toBeGreaterThan(0);
    const realCheckIds = realVerifierCheckIds();
    for (const claim of claims) {
      expect(realCheckIds, claim.checkId).toContain(claim.checkId);
    }
    const report = diagramChartSkillMatchesSchemas();
    expect(report.checkClaims).toHaveLength(claims.length);
  });

  it("offers no executable code block to the model (data fences only)", () => {
    const text = skillText();
    expect(checkNoExecutableFences(text, ["skill-front-matter", "skill-limit-claims", "skill-check-claims", "text"])).toEqual([]);
    const infos = extractFencedBlocks(text).map((block) => block.info);
    expect(infos).toContain("skill-front-matter");
    expect(infos).toContain("skill-limit-claims");
    expect(infos).toContain("skill-check-claims");
    expect(infos).not.toContain("bash");
  });

  // ---- negative paths (each mutates one input; the same code path fails) ----

  it("fail: a limit claim that drifts from the schema", () => {
    const drifted = {
      ...CONTENT_COMPONENT_PARAMETERS,
      "content.chart": CONTENT_COMPONENT_PARAMETERS["content.chart"].map((parameter) =>
        parameter.name === "width" ? { ...parameter, maximum: 4095 } : parameter,
      ),
    };
    const mismatches = compareSkillLimitClaims(parseSkillLimitClaims(skillText()), drifted);
    expect(mismatches.join("\n")).toContain("content.chart.width.maximum");
  });

  it("fail: a nonexistent tool in the front matter", () => {
    const frontMatter: SkillFrontMatter = {
      ...parseSkillFrontMatter(skillText()),
      requiredTools: [...parseSkillFrontMatter(skillText()).requiredTools, "remove_shot"],
    };
    const mismatches = compareSkillFrontMatter(frontMatter, realTools, [...CONTENT_COMPONENT_IDS]);
    expect(mismatches.join("\n")).toContain("remove_shot");
    const report = diagramChartSkillMatchesSchemas({ frontMatter, realTools });
    expect(report.ok).toBe(false);
    expect(report.mismatches.join("\n")).toContain("remove_shot");
  });

  it("fail: a nonexistent tool named in the prose", () => {
    const mismatches = compareSkillNamedTokens(
      skillText() + "\nCall `write_file` to save the figure.\n",
      realTools,
      [...CONTENT_COMPONENT_IDS],
      realErrorCodesForSkillScan(),
    );
    expect(mismatches.join("\n")).toContain("write_file");
  });

  it("fail: an example with an invalid parameter in a test copy", () => {
    const invalid: SkillExample = {
      file: "injected.json",
      component: "content.chart",
      params: {
        width: 1280,
        height: 720,
        chartType: "radar",
        series: [{ name: "a", values: [1, 2] }],
        axis: { xLabel: "x", yLabel: "y" },
      },
    };
    const report = diagramChartSkillMatchesSchemas({ examples: [invalid] });
    expect(report.ok).toBe(false);
    expect(report.mismatches.join("\n")).toContain("CONTENT_PARAM_UNKNOWN_CHART_TYPE");
  });

  it("fail: an example whose edge names an undeclared node id", () => {
    const invalid: SkillExample = {
      file: "injected-diagram.json",
      component: "content.architecture",
      params: {
        width: 1280,
        height: 720,
        nodes: [{ id: "a", label: "A", x: 0, y: 0, width: 100, height: 60 }],
        edges: [{ from: "a", to: "ghost" }],
      },
    };
    const report = diagramChartSkillMatchesSchemas({ examples: [invalid] });
    expect(report.ok).toBe(false);
    expect(report.mismatches.join("\n")).toContain("CONTENT_PARAM_STRUCTURE");
  });

  it("fail: an example that smuggles a path into a CAS field", () => {
    const invalid: SkillExample = {
      file: "injected-image.json",
      component: "content.image",
      params: { width: 320, height: 240, assetHash: "../secret.png" },
    };
    const report = diagramChartSkillMatchesSchemas({ examples: [invalid] });
    expect(report.ok).toBe(false);
    expect(report.mismatches.join("\n")).toContain("CONTENT_PARAM_PATH");
  });

  it("fail: a check claim citing an unregistered Verifier check id", () => {
    const bad: SkillCheckClaim = { checkId: "Q99", purpose: "an invented check" };
    const report = diagramChartSkillMatchesSchemas({ checkClaims: [...parseSkillCheckClaims(skillText()), bad] });
    expect(report.ok).toBe(false);
    expect(report.mismatches.join("\n")).toContain("Q99");
  });

  it("fail: an executable fence offered to the model", () => {
    const offenders = checkNoExecutableFences(`${skillText()}\n\`\`\`bash\nrm -rf /\n\`\`\`\n`, [
      "skill-front-matter",
      "skill-limit-claims",
      "skill-check-claims",
      "text",
    ]);
    expect(offenders.join("\n")).toContain("bash");
  });

  it("fail: a missing front-matter block is refused", () => {
    expect(() => parseSkillFrontMatter("# no front matter here\n")).toThrow(/skill-front-matter/);
  });
});
