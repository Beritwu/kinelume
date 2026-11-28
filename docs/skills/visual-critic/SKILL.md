---
name: visual-critic
description: Run mechanical Visual QA probes and clean-context frame inspection after render, mapping findings to exact update_shot fixes.
---

# Visual Critic Skill (Automated QA & Self-Healing Repair Loop)

Run this skill after `render` (preview or export) and before delivering the final video. Inspect rendered evidence with fresh eyes — never ship the first render unchecked.

## 1. Mechanical Visual QA Gate (`@motion/measurement-producers`)

Evaluate rendered frames with `analyzeMotionQa`, `auditRestFrameLayoutBoxes`, and `buildVisualQaRepairHints`:

| Finding Code                | Meaning                              | Exact Parameter Fix (`update_shot`)                                                                    |
| --------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `SINGLE_FRAME_POP`          | 1-frame flash or drop at `frameSpan` | Align transition `durationFrames` and keyframe boundaries so layers never gap for 1 frame              |
| `DEAD_MOTION_SPAN`          | Motionless stretch `>= 1.2s`         | Trim `durationFrames`, add gentle `camera.move` (`amount: 0.08`), or trigger next `morph` step earlier |
| `FLAT_OPENING`              | First 5s peak motion too low         | Start typing/reveal or camera push within frames `0..15`                                               |
| `EMPTY_POSTER_FRAME`        | Frame 0 is blank/solid               | Mount hero editor window or headline at frame 0 instead of fading up from black                        |
| `TEXT_CUT_OFF_FRAME`        | Text extends past viewport edge      | Lower `fontSize` by 2–4px, trim line length, or use `lineRange`                                        |
| `TEXT_CLIPPED_BY_CONTAINER` | Text clipped by parent bounds        | Reduce copy length or switch `callout.placement` to `"bottom"`                                         |
| `TEXT_OCCLUDED_BY_LAYER`    | Higher layer covers active text      | Reposition `callout` to a non-overlapping line or `placement: "bottom"`                                |

## 2. Clean-Context Visual Review Checklist

When inspecting the rendered Contact Sheet / key PNGs:

1. **Legibility**: Is every highlighted line and callout crisp at half-size preview?
2. **Focus hierarchy**: Does the eye immediately land on the intended lines (`highlight` + dimmed context)?
3. **Transition hygiene**: Are wipes/slides clean with zero stray white fog or clipped text mid-hold?
4. **Preserve human Studio edits**: When applying fixes via `update_shot`, modify only the flagged parameters and never overwrite manual `Scene Studio` adjustments.
