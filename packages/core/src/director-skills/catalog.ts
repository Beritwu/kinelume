// M7-01 — catalog of the six global director skills.

import type { LibraryPayloadV2 } from "../library/contract.js";

import {
  DIRECTOR_SKILL_CODES,
  DirectorSkillError,
  type DirectorPromptContextOptions,
  type DirectorSkill,
  type DirectorSkillAntiSlopCheck,
  type DirectorNumericBudget,
  type DirectorSkillCode,
  type DirectorSkillLibraryContent,
  type DirectorSkillRule,
  type DirectorSkillStage,
} from "./contract.js";

type DirectorSkillDefinition = Omit<DirectorSkill, "toLibrarySkillPayload">;

const SKILL_VERSION = "1.0.0";

function rules(...entries: readonly DirectorSkillRule[]): readonly DirectorSkillRule[] {
  return Object.freeze(entries.map((entry) => Object.freeze(entry)));
}

function antiSlop(
  ...entries: readonly DirectorSkillAntiSlopCheck[]
): readonly DirectorSkillAntiSlopCheck[] {
  return Object.freeze(entries.map((entry) => Object.freeze(entry)));
}

function budgets(...entries: readonly DirectorNumericBudget[]): readonly DirectorNumericBudget[] {
  return Object.freeze(entries.map((entry) => Object.freeze(entry)));
}

function defineDirectorSkill(definition: DirectorSkillDefinition): DirectorSkill {
  return Object.freeze({
    ...definition,
    toLibrarySkillPayload(): LibraryPayloadV2 {
      const content: DirectorSkillLibraryContent = {
        kind: "skill",
        skillCode: definition.code,
        stage: definition.stage,
        version: definition.version,
        title: definition.title,
        summary: definition.summary,
        rules: definition.rules,
        antiSlopChecks: definition.antiSlopChecks,
        numericBudgets: definition.numericBudgets,
      };
      return {
        schemaVersion: 2,
        kind: "skill",
        requires: { adapterId: "core-director-skills" },
        dependencies: [],
        parameters: [],
        content,
        provenance: {
          sourceUrl: "https://video-master.local/director-skills",
          upstreamRef: `vm-director-skills@${definition.version}#${definition.code}`,
          license: "UNLICENSED",
          attribution: "Video Master internal director guidance",
        },
        declaredScope: { kind: "global" },
      };
    },
  });
}

/** `S-01` — story spine, hook and shot-scale alternation. */
const STORYBOARD = defineDirectorSkill({
  id: "vm-director-storyboard",
  code: "S-01",
  stage: "storyboard",
  version: SKILL_VERSION,
  title: "Director Storyboard",
  summary:
    "Lock a three-second hook, alternate shot scale and make every shot carry exactly one thesis before authoring.",
  rules: rules(
    {
      id: "S-01-R1",
      rule: "Open on a concrete subject or problem: the hero must be visible by frame 0, never a solid black or empty poster frame.",
      rationale: "The first three seconds decide whether the audience keeps watching.",
    },
    {
      id: "S-01-R2",
      rule: "Alternate shot scale (wide establishing → focused detail → proof) and never repeat the same framing three shots in a row.",
      rationale: "Identical scale reads as a slide deck, not a film.",
    },
    {
      id: "S-01-R3",
      rule: "Give every shot exactly one thesis and keep the headline at or below 22 CJK characters.",
      rationale: "One idea per shot is what a low-cost model can execute reliably.",
    },
    {
      id: "S-01-R4",
      rule: "Assign every shot a narrative role (hook / turn / proof / payoff) and an explicit seam handoff to the next shot.",
      rationale: "Continuity is planned, not improvised in the prompt.",
    },
    {
      id: "S-01-R5",
      rule: "End on a clean payoff and cap the final static hold at 42 frames.",
      rationale: "A long dead hold makes the film feel unfinished.",
    },
  ),
  antiSlopChecks: antiSlop(
    {
      id: "S-01-A1",
      check: "Frame 0 shows the hero, title or real evidence",
      failWhen: "frame 0 is empty, solid black or a generic logo card",
    },
    {
      id: "S-01-A2",
      check: "Shot scale alternates",
      failWhen: "the same framing repeats for three consecutive shots",
    },
    {
      id: "S-01-A3",
      check: "Headline is one thesis",
      failWhen: "the headline exceeds 22 CJK characters or stacks two ideas",
    },
    {
      id: "S-01-A4",
      check: "Payoff closes cleanly",
      failWhen: "the final hold exceeds 42 frames or ends mid-motion",
    },
  ),
  numericBudgets: budgets(
    {
      key: "hookSeconds",
      value: 3,
      unit: "seconds",
      description: "Maximum time to land the concrete hook.",
    },
    {
      key: "hookFrames",
      value: 90,
      unit: "frames@30fps",
      description: "Frame equivalent of the three-second hook.",
    },
    {
      key: "maxHeadlineCjkChars",
      value: 22,
      unit: "characters",
      description: "Hard cap for a single CJK headline thesis.",
    },
    {
      key: "thesesPerShot",
      value: 1,
      unit: "thesis",
      description: "Exactly one argument per shot.",
    },
    {
      key: "endHoldMaxFrames",
      value: 42,
      unit: "frames@30fps",
      description: "Maximum final static hold.",
    },
  ),
});

/** `S-02` — one locked style pack and honest asset routing. */
const STYLE_ROUTER = defineDirectorSkill({
  id: "vm-style-and-asset-router",
  code: "S-02",
  stage: "asset-route",
  version: SKILL_VERSION,
  title: "Style and Asset Router",
  summary:
    "Lock one StylePack per film, compose environment + layout + subject, and route honestly through the three-stage selector.",
  rules: rules(
    {
      id: "S-02-R1",
      rule: "Lock exactly one StylePack for the whole film; never mix two visual systems in one piece.",
      rationale: "A single palette/type system is the cheapest signal of craft.",
    },
    {
      id: "S-02-R2",
      rule: "Compose environment, layout and subject explicitly before choosing any library component.",
      rationale: "Component choice must serve a planned composition, not replace it.",
    },
    {
      id: "S-02-R3",
      rule: "Run Stage 1 hard filter → Stage 2 recall → Stage 3 SelectorPort and accept only a pin returned by the library.",
      rationale: "Never invent or hand-type a library pin.",
    },
    {
      id: "S-02-R4",
      rule: "When selector confidence is below 0.65, respect the typed AssetGapTicket instead of forcing a bad match.",
      rationale: "An honest gap is cheaper than a wrong asset.",
    },
    {
      id: "S-02-R5",
      rule: "Route photoreal B-roll/audio gaps to aigc-media and procedural effect/layout gaps to frontier-pack-authoring.",
      rationale: "The gap route names the only two legitimate remediation tracks.",
    },
  ),
  antiSlopChecks: antiSlop(
    {
      id: "S-02-A1",
      check: "One locked StylePack",
      failWhen: "two or more palettes or font systems appear in one film",
    },
    {
      id: "S-02-A2",
      check: "Pins come from the selector",
      failWhen: "a pin is fabricated, guessed or copied from a description string",
    },
    {
      id: "S-02-A3",
      check: "Gap tickets are respected",
      failWhen: "a low-confidence gap is ignored and an unrelated asset is forced",
    },
    {
      id: "S-02-A4",
      check: "Selection metadata is concrete",
      failWhen: 'intentSummary is boilerplate such as "Community SVG"',
    },
    {
      id: "S-02-A5",
      check: "Licenses are allowed",
      failWhen: "a candidate is used outside the caller's allowedLicenses",
    },
  ),
  numericBudgets: budgets(
    {
      key: "stylePacksPerFilm",
      value: 1,
      unit: "pack",
      description: "A film locks one StylePack from first to last shot.",
    },
    {
      key: "confidenceThreshold",
      value: 0.65,
      unit: "probability",
      description: "Minimum Stage-3 confidence before locking a pin.",
    },
    {
      key: "selectorTopK",
      value: 15,
      unit: "candidates",
      description: "Stage-2 recall size handed to the SelectorPort.",
    },
    {
      key: "maxDistinctFontFamilies",
      value: 2,
      unit: "families",
      description: "Heading + body at most; no third display face.",
    },
  ),
});

/** `S-03` — motion choreography. */
const MOTION = defineDirectorSkill({
  id: "vm-motion-choreography",
  code: "S-03",
  stage: "motion",
  version: SKILL_VERSION,
  title: "Motion Choreography",
  summary: "Snappy entrances, faster exits, tight stagger and at most one elastic bounce per shot.",
  rules: rules(
    {
      id: "S-03-R1",
      rule: "Enter fast and leave faster: set the exit duration to roughly 70% of the entrance duration.",
      rationale: "Exits that linger steal attention from the next beat.",
    },
    {
      id: "S-03-R2",
      rule: "Stagger sibling elements by 3–5 frames; never animate a whole group in perfect unison.",
      rationale: "A small stagger reads as intentional choreography.",
    },
    {
      id: "S-03-R3",
      rule: "Allow at most one explicit elastic/spring bounce per shot, and only on the hero element.",
      rationale: "Repeated bounce is the most recognizable AI-slop tell.",
    },
    {
      id: "S-03-R4",
      rule: "Tie every motion to hierarchy or causality; remove motion that carries no meaning.",
      rationale: "Motion is information, not decoration.",
    },
  ),
  antiSlopChecks: antiSlop(
    {
      id: "S-03-A1",
      check: "Exit is faster than entrance",
      failWhen: "exit duration is >= entrance duration",
    },
    {
      id: "S-03-A2",
      check: "Stagger is in range",
      failWhen: "stagger is below 3 frames or above 5 frames",
    },
    {
      id: "S-03-A3",
      check: "At most one elastic bounce",
      failWhen: "two or more elements use spring/elastic easing in one shot",
    },
    {
      id: "S-03-A4",
      check: "Every element moves for a reason",
      failWhen: "decorative motion is applied to non-hierarchical or background elements",
    },
  ),
  numericBudgets: budgets(
    {
      key: "exitSpeedupRatio",
      value: 0.7,
      unit: "ratio",
      description: "Exit duration is ~30% shorter than the entrance.",
    },
    {
      key: "staggerMinFrames",
      value: 3,
      unit: "frames",
      description: "Minimum sibling stagger.",
    },
    {
      key: "staggerMaxFrames",
      value: 5,
      unit: "frames",
      description: "Maximum sibling stagger.",
    },
    {
      key: "maxElasticBouncesPerShot",
      value: 1,
      unit: "bounce",
      description: "One explicit elastic bounce at most.",
    },
    {
      key: "snappyEnterFrames",
      value: 10,
      unit: "frames",
      description: "Target entrance length for a snappy reveal.",
    },
  ),
});

/** `S-04` — cinematic UI direction of photography. */
const UI_DP = defineDirectorSkill({
  id: "vm-cinematic-ui-dp",
  code: "S-04",
  stage: "ui-dp",
  version: SKILL_VERSION,
  title: "Cinematic UI Director of Photography",
  summary:
    "Give the proof zone most of the frame, keep type legible and stage hover/click response into a cut on action.",
  rules: rules(
    {
      id: "S-04-R1",
      rule: "Allocate at least 55% of frame width to the proof zone (real UI, code, chart or terminal).",
      rationale: "Proof is the product; chrome is support.",
    },
    {
      id: "S-04-R2",
      rule: "Keep body text at or above 4% of frame height and preserve safe margins.",
      rationale: "Unreadable text is a failed shot regardless of motion quality.",
    },
    {
      id: "S-04-R3",
      rule: "Stage interaction as 6-frame hover → 3-frame click → visible response → cut on action.",
      rationale: "A response the viewer sees makes the action believable.",
    },
    {
      id: "S-04-R4",
      rule: "Motivate camera moves with subject or proof focus; never drift without a target.",
      rationale: "Unmotivated camera motion reads as stock filler.",
    },
    {
      id: "S-04-R5",
      rule: "Cut on action, not after the action has visibly finished.",
      rationale: "Cutting before the settle keeps energy across the seam.",
    },
  ),
  antiSlopChecks: antiSlop(
    {
      id: "S-04-A1",
      check: "Proof zone dominates",
      failWhen: "the proof zone is narrower than 55% of frame width",
    },
    {
      id: "S-04-A2",
      check: "Text is legible",
      failWhen: "body text is below 4% of frame height",
    },
    {
      id: "S-04-A3",
      check: "Interaction has a visible response",
      failWhen: "the click fires but no response is shown before the cut",
    },
    {
      id: "S-04-A4",
      check: "No fake HUD clutter",
      failWhen: "decorative REC dots, timestamps or page counters appear",
    },
  ),
  numericBudgets: budgets(
    {
      key: "proofZoneMinWidthRatio",
      value: 0.55,
      unit: "ratio",
      description: "Minimum proof-zone width share.",
    },
    {
      key: "minTextHeightRatio",
      value: 0.04,
      unit: "ratio",
      description: "Minimum body-text height share.",
    },
    {
      key: "hoverFrames",
      value: 6,
      unit: "frames",
      description: "Hover dwell before click.",
    },
    {
      key: "clickFrames",
      value: 3,
      unit: "frames",
      description: "Click-to-response window.",
    },
    {
      key: "safeMarginRatio",
      value: 0.05,
      unit: "ratio",
      description: "Minimum inset from every frame edge.",
    },
  ),
});

/** `S-05` — voice and rhythm. */
const VOICE = defineDirectorSkill({
  id: "vm-voice-and-rhythm",
  code: "S-05",
  stage: "voice",
  version: SKILL_VERSION,
  title: "Voice and Rhythm",
  summary:
    "Write for the ear, respect locale rate budgets and lead each spoken word with a 1–2 frame visual cue.",
  rules: rules(
    {
      id: "S-05-R1",
      rule: "Trim spoken copy to what the picture cannot already show; write for the ear, not the page.",
      rationale: "Narration should add meaning, not duplicate captions.",
    },
    {
      id: "S-05-R2",
      rule: "Respect locale rate budgets instead of racing the narrator.",
      rationale: "Overspeed narration is the fastest way to sound synthetic.",
    },
    {
      id: "S-05-R3",
      rule: "Lead each spoken word with a 1–2 frame `@word:` visual cue so text and voice land together.",
      rationale: "A tiny visual lead makes sync feel intentional.",
    },
    {
      id: "S-05-R4",
      rule: "Break sentences at breathing points and keep captions identical to the spoken copy.",
      rationale: "Mismatched captions break trust immediately.",
    },
  ),
  antiSlopChecks: antiSlop(
    {
      id: "S-05-A1",
      check: "Narration stays inside the locale rate",
      failWhen: "the spoken rate exceeds the locale budget",
    },
    {
      id: "S-05-A2",
      check: "Visual cue leads by 1–2 frames",
      failWhen: "the `@word:` cue lags the audio or leads by more than 2 frames",
    },
    {
      id: "S-05-A3",
      check: "Captions mirror speech",
      failWhen: "caption text differs from the spoken copy",
    },
    {
      id: "S-05-A4",
      check: "Sentences breathe",
      failWhen: "a single sentence runs longer than 6 seconds without a pause",
    },
  ),
  numericBudgets: budgets(
    {
      key: "visualLeadMinFrames",
      value: 1,
      unit: "frames",
      description: "Minimum `@word:` visual lead.",
    },
    {
      key: "visualLeadMaxFrames",
      value: 2,
      unit: "frames",
      description: "Maximum `@word:` visual lead.",
    },
    {
      key: "zhCjkCharsPerSecond",
      value: 5,
      unit: "chars/s",
      description: "Comfortable Mandarin narration rate.",
    },
    {
      key: "enWordsPerSecond",
      value: 2.8,
      unit: "words/s",
      description: "Comfortable English narration rate.",
    },
    {
      key: "maxSentenceSeconds",
      value: 6,
      unit: "seconds",
      description: "Longest sentence before a breath.",
    },
  ),
});

/** `S-06` — visual critic. */
const CRITIC = defineDirectorSkill({
  id: "vm-visual-critic",
  code: "S-06",
  stage: "critic",
  version: SKILL_VERSION,
  title: "Visual Critic",
  summary:
    "Review a contact sheet against a fixed checklist and remediate only the failing shots with targeted update_shot calls.",
  rules: rules(
    {
      id: "S-06-R1",
      rule: "Review a contact sheet of at least four key frames before approving any film.",
      rationale: "A poster-frame glance cannot catch continuity or legibility defects.",
    },
    {
      id: "S-06-R2",
      rule: "Run the fixed checklist: non-empty frame 0, visible proof, readable headline, coherent palette, honest motion, safe captions.",
      rationale: "The same checklist every review keeps findings comparable.",
    },
    {
      id: "S-06-R3",
      rule: "Remediate with targeted `update_shot` patches, never a full re-authoring for one defect.",
      rationale: "Bounded repair preserves what already works.",
    },
    {
      id: "S-06-R4",
      rule: "Attach frame/timecode evidence to every finding and re-render only the affected shots.",
      rationale: "Evidence makes the repair reviewable and the cost bounded.",
    },
  ),
  antiSlopChecks: antiSlop(
    {
      id: "S-06-A1",
      check: "Contact sheet exists",
      failWhen: "a film is approved without a contact-sheet review",
    },
    {
      id: "S-06-A2",
      check: "Findings are specific",
      failWhen: 'a finding says only "looks bad" with no evidence ref or timecode',
    },
    {
      id: "S-06-A3",
      check: "Repair is bounded",
      failWhen: "one defect triggers a full re-authoring of every shot",
    },
    {
      id: "S-06-A4",
      check: "Unmeasured checks are not passes",
      failWhen: "a check with no producer measurement is reported as passing",
    },
  ),
  numericBudgets: budgets(
    {
      key: "contactSheetMinFrames",
      value: 4,
      unit: "frames",
      description: "Minimum key frames in a review contact sheet.",
    },
    {
      key: "evidenceRefsPerFinding",
      value: 1,
      unit: "ref",
      description: "At least one evidence reference per finding.",
    },
    {
      key: "maxRemediationShotsPerFinding",
      value: 1,
      unit: "shot",
      description: "One targeted shot patch per finding.",
    },
  ),
});

/** All six global director skills, ordered `S-01..S-06`. */
export const DIRECTOR_SKILLS: readonly DirectorSkill[] = Object.freeze([
  STORYBOARD,
  STYLE_ROUTER,
  MOTION,
  UI_DP,
  VOICE,
  CRITIC,
]);

export const DIRECTOR_SKILL_BY_CODE: Readonly<Record<DirectorSkillCode, DirectorSkill>> =
  Object.freeze(
    Object.fromEntries(DIRECTOR_SKILLS.map((skill) => [skill.code, skill])) as Record<
      DirectorSkillCode,
      DirectorSkill
    >,
  );

export const DIRECTOR_SKILL_BY_STAGE: Readonly<Record<DirectorSkillStage, DirectorSkill>> =
  Object.freeze(
    Object.fromEntries(DIRECTOR_SKILLS.map((skill) => [skill.stage, skill])) as Record<
      DirectorSkillStage,
      DirectorSkill
    >,
  );

/** Look one skill up by stage (`storyboard`) or code (`S-01`). */
export function getDirectorSkill(
  stageOrCode: DirectorSkillStage | DirectorSkillCode,
): DirectorSkill {
  const byStage = DIRECTOR_SKILLS.find((skill) => skill.stage === stageOrCode);
  if (byStage !== undefined) return byStage;
  const byCode = DIRECTOR_SKILLS.find((skill) => skill.code === stageOrCode);
  if (byCode !== undefined) return byCode;
  if ((DIRECTOR_SKILL_CODES as readonly string[]).includes(stageOrCode)) {
    throw new DirectorSkillError(
      "DIRECTOR_SKILL_UNKNOWN_CODE",
      `no director skill registered for code ${JSON.stringify(stageOrCode)}`,
    );
  }
  throw new DirectorSkillError(
    "DIRECTOR_SKILL_UNKNOWN_STAGE",
    `no director skill registered for stage ${JSON.stringify(stageOrCode)}`,
  );
}

function formatBudget(budget: DirectorNumericBudget): string {
  return `- \`${budget.key}\` = ${budget.value} ${budget.unit} — ${budget.description}`;
}

/**
 * Format one skill as a concise, stage-scoped prompt context. Shared by the
 * built-in catalog and the installed V2 `skill` package loader so both paths
 * produce byte-identical guidance.
 */
export function formatDirectorSkillPrompt(
  skill: DirectorSkill,
  options: DirectorPromptContextOptions = {},
): string {
  const lines: string[] = [
    `### ${skill.code} · ${skill.id} (v${skill.version})`,
    "",
    skill.summary,
    "",
    "Rules:",
    ...skill.rules.map((rule) => `- [${rule.id}] ${rule.rule}`),
  ];
  if (options.includeAntiSlop !== false) {
    lines.push("", "Anti-slop checks:");
    for (const check of skill.antiSlopChecks) {
      lines.push(`- [${check.id}] ${check.check} — fail when ${check.failWhen}`);
    }
  }
  if (options.includeNumericBudgets !== false) {
    lines.push("", "Numeric budgets:");
    for (const budget of skill.numericBudgets) lines.push(formatBudget(budget));
  }
  lines.push(
    "",
    `Stay inside the ${skill.stage} stage. Do not apply rules owned by another director skill.`,
  );
  return lines.join("\n");
}

/**
 * Build a concise, stage-scoped prompt context for DeepSeek V4.1 Flash. Only the
 * rules of the requested stage are emitted so the model is never distracted by
 * guidance that belongs to another pipeline step.
 */
export function buildDirectorPromptContext(
  stage: DirectorSkillStage,
  options: DirectorPromptContextOptions = {},
): string {
  return formatDirectorSkillPrompt(getDirectorSkill(stage), options);
}
