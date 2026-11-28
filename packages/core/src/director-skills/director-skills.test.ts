// M7-01 — six global director skills catalog tests.

import { describe, expect, it } from "vitest";

import { validateLibraryPayloadV2 } from "../library/index.js";

import {
  DIRECTOR_SKILLS,
  DIRECTOR_SKILL_BY_CODE,
  DIRECTOR_SKILL_BY_STAGE,
  DIRECTOR_SKILL_CODES,
  DIRECTOR_SKILL_STAGES,
  DirectorSkillError,
  buildDirectorPromptContext,
  getDirectorSkill,
} from "./index.js";

describe("M7-01 global director skills", () => {
  it("exports exactly S-01..S-06 in stage order", () => {
    expect(DIRECTOR_SKILLS).toHaveLength(6);
    expect(DIRECTOR_SKILLS.map((skill) => skill.code)).toEqual([...DIRECTOR_SKILL_CODES]);
    expect(DIRECTOR_SKILLS.map((skill) => skill.stage)).toEqual([...DIRECTOR_SKILL_STAGES]);
    expect(DIRECTOR_SKILLS.map((skill) => skill.id)).toEqual([
      "vm-director-storyboard",
      "vm-style-and-asset-router",
      "vm-motion-choreography",
      "vm-cinematic-ui-dp",
      "vm-voice-and-rhythm",
      "vm-visual-critic",
    ]);
  });

  it("gives every skill structured rules, anti-slop checks and numeric budgets", () => {
    for (const skill of DIRECTOR_SKILLS) {
      expect(skill.version).toBe("1.0.0");
      expect(skill.rules.length).toBeGreaterThanOrEqual(3);
      expect(skill.antiSlopChecks.length).toBeGreaterThanOrEqual(3);
      expect(skill.numericBudgets.length).toBeGreaterThanOrEqual(3);
      expect(skill.rules.every((rule) => rule.id.startsWith(`${skill.code}-R`))).toBe(true);
      expect(skill.antiSlopChecks.every((check) => check.id.startsWith(`${skill.code}-A`))).toBe(
        true,
      );
      expect(skill.antiSlopChecks.every((check) => check.failWhen.length > 0)).toBe(true);
      expect(skill.numericBudgets.every((budget) => Number.isFinite(budget.value))).toBe(true);
    }
  });

  it("publishes each skill as a kind:skill Library V2 payload", () => {
    for (const skill of DIRECTOR_SKILLS) {
      const payload = skill.toLibrarySkillPayload();
      expect(payload.schemaVersion).toBe(2);
      expect(payload.kind).toBe("skill");
      expect(payload.declaredScope).toEqual({ kind: "global" });
      expect(payload.requires.adapterId).toBe("core-director-skills");
      expect(payload.parameters).toEqual([]);
      expect(payload.dependencies).toEqual([]);
      expect(payload.content).toMatchObject({
        kind: "skill",
        skillCode: skill.code,
        stage: skill.stage,
        version: skill.version,
        title: skill.title,
      });
      // `skill` is a ready V2 kind: the payload validates cleanly.
      const validation = validateLibraryPayloadV2(payload);
      expect(validation.valid).toBe(true);
      expect(validation.issues).toEqual([]);
    }
  });

  it("looks skills up by stage or code and rejects unknown values", () => {
    expect(getDirectorSkill("storyboard")).toBe(DIRECTOR_SKILL_BY_CODE["S-01"]);
    expect(getDirectorSkill("S-06")).toBe(DIRECTOR_SKILL_BY_STAGE.critic);
    expect(DIRECTOR_SKILL_BY_CODE["S-04"].id).toBe("vm-cinematic-ui-dp");
    expect(() => getDirectorSkill("unknown-stage" as never)).toThrow(DirectorSkillError);
    expect(() => getDirectorSkill("S-99" as never)).toThrow(DirectorSkillError);
  });

  it("builds a stage-scoped prompt context without leaking other stages", () => {
    const context = buildDirectorPromptContext("storyboard");
    expect(context).toContain("S-01");
    expect(context).toContain("vm-director-storyboard");
    expect(context).toContain("maxHeadlineCjkChars");
    expect(context).toContain("22");
    expect(context).toContain("Anti-slop checks:");
    expect(context).toContain("Numeric budgets:");
    expect(context).not.toContain("vm-cinematic-ui-dp");
    expect(context).not.toContain("S-04-R1");
  });

  it("can omit anti-slop checks and numeric budgets", () => {
    const compact = buildDirectorPromptContext("voice", {
      includeAntiSlop: false,
      includeNumericBudgets: false,
    });
    expect(compact).toContain("S-05");
    expect(compact).not.toContain("Anti-slop checks:");
    expect(compact).not.toContain("Numeric budgets:");
    expect(compact).not.toContain("zhCjkCharsPerSecond");
  });

  it("throws a typed error for an unknown stage", () => {
    try {
      buildDirectorPromptContext("unknown" as never);
    } catch (error) {
      expect(error).toBeInstanceOf(DirectorSkillError);
      expect((error as DirectorSkillError).code).toBe("DIRECTOR_SKILL_UNKNOWN_STAGE");
      return;
    }
    throw new Error("expected a DirectorSkillError");
  });
});
