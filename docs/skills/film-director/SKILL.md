---
name: film-director
description: Plan shot beats, handoff continuity, and enforce anti-PPT craft rules before calling create_shot.
---

# Film Director Skill (Story Spine & Anti-Slop)

Load this skill **before** calling `create_shot`. It prevents slide-deck / AI-slop output and locks a coherent narrative spine across all shots.

## 1. Mandatory Pre-Shot Plan (PAGE + Beat Table)

Before authoring Shot 1, write a compact brief:

- **P (Problem)**: What concrete pain or concept does the viewer see in the first 3 seconds?
- **A (Audience)**: Developer, technical buyer, or general learner?
- **G (Goal)**: One belief the viewer leaves with.
- **E (Emotion)**: Crisp confidence, tactile precision, or editorial clarity.

Then map every shot to one narrative role and one visual handoff:

| Beat | Role     | Framing                                                       | Seam Handoff to Next Shot         |
| ---- | -------- | ------------------------------------------------------------- | --------------------------------- |
| 1    | `Hook`   | Hero subject visible at frame 0 (never solid black)           | `wipe` / `slide` / `push-left`    |
| 2    | `Turn`   | Closer framing (`autoFocusZoom: true` or `cinematic-macro`)   | Match exit direction              |
| 3    | `Proof`  | Code `morph` / `diff` or real terminal evidence               | `whip-pan` or crisp cut on action |
| 4    | `Payoff` | Clean brand outro or key metric; hold `<= 42` frames (`1.4s`) | End cleanly                       |

## 2. Hard Anti-Slop Bans

1. **No empty Frame 0**: Pre-mount the hero window or title on frame 0 so the poster frame passes `EMPTY_POSTER_FRAME`.
2. **No fake corner HUDs**: Never clutter corners with decorative timestamps, fake REC dots, or "01 / 04" page numbers.
3. **No empty 3-word slogans**: Show real code, real diffs, or concrete numbers instead of "Unlock the future".
4. **No dead holds**: Never leave the screen motionless for `>= 1.2s` (36 frames @ 30fps); keep subtle camera drift, typing, or a beat reveal active.
5. **No uniform framing**: Alternate wide → focused close-up (`autoFocusZoom` / `cinematic-macro`) → terminal/proof; never repeat identical framing 3 shots in a row.
6. **No white-fog cuts**: Choose explicit geometric/optical transitions (`wipe`, `slide`, `iris`, `blur-push`, `push-left`, `whip-pan`) matching movement direction.
7. **End hold cap**: Keep final static hold `<= 42` frames (`1.4s` @ 30fps).
