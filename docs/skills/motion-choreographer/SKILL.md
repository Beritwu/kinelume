---
name: motion-choreographer
description: Choreograph three-layer motion, Magic Move code morphs, semantic focus zoom, and frame-synced SFX cues.
---

# Motion Choreographer Skill (Timing, Curves & SFX Sync)

Use this skill when authoring `content.code` morph/focus sequences, `motion.scene` keyframes, and procedural SFX alignment.

## 1. Three-Layer Motion Law

Every shot should separate motion into three disciplined layers:

1. **Primary (Hero)**: The code block, diff, terminal command, or main headline — arrives decisively (front-loaded cubic deceleration) and settles cleanly.
2. **Secondary (Support)**: Highlight focus rail, callout bubble (`callout: { line, text }`), or exit badge — enters `2–6` frames after Primary settles.
3. **Ambient (Life)**: Subtle camera push (`amount: 0.08–0.14`) or cursor blink — prevents dead motionless stretches (`DEAD_MOTION_SPAN`) without distracting from reading.

## 2. Code Walkthrough Best Practices

- **Prefer `mode: "morph"` (`steps[]`) over abrupt cuts** when evolving the same function from v1 → v2:
  - Set `holdFrames: 45–60` (`1.5–2.0s`) on readable states and `transitionFrames: 20–24` (`0.65–0.8s`) for the LCS glide.
- **Never guess camera pixel offsets for code close-ups**:
  - Pass `highlight: [{ startLine, endLine }]` + `autoFocusZoom: true` + `dimUnfocused: true`; the renderer computes exact vertical focus bounds deterministically.
- **Keep code snippets scannable**: `<= 14` visible lines per shot at `fontSize: 20–24` on `1280×720`.

## 3. Frame-Synced Audio & Visual Lead

- Derive procedural SFX cues via `deriveCodeWalkthroughSfxCues` / `renderSfxCueTrackWav`:
  - **Keystrokes**: throttled mechanical ticks (`gain: 0.30–0.38`) during `typing` mode.
  - **Transitions**: place `whoosh` `1` frame before the cut/wipe (`atFrame - 1`) for tight perceived sync.
  - **Highlights / Callouts**: subtle `chime` (`gain: 0.40`) or `impact` (`gain: 0.60`) on the landing frame.
- **Limit explicit bounce**: At most one spring overshoot across an entire 20–30s film; reserve it for the payoff beat.
