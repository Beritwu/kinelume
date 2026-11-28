---
name: style-matchmaker
description: Route any topic or brand brief to the right Video Master Style Pack (sp-01..sp-16) and matching code/terminal skin with One-World consistency.
---

# Style Matchmaker Skill (16-Pack Routing & Brand Adaptation)

Use this skill to pick **one** cohesive visual world for the entire video and keep `content.code` / `content.terminal` skins aligned with the chosen Style Pack.

## 1. Topic → Style Pack + Code Skin Decision Table

| Topic / Genre                          | Primary Style Pack                                            | Matching `content.code` / `content.terminal` `skin` | Camera & Transition Voice                |
| -------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------- | ---------------------------------------- |
| SaaS / AI / Developer Launch           | `sp-01-kinetic-glass-launch` or `sp-06-dev-terminal-showcase` | `dark-2026` / `apple-terminal-pro`                  | `cinematic-macro` + `wipe` / `push-left` |
| Editorial / Minimalist / Design System | `sp-08-swiss-editorial-grid`                                  | `swiss-light`                                       | Restrained `push` + crisp `slide`        |
| Bold Gen-Z / Indie Tool / High-Energy  | `sp-09-neobrutalist-pop`                                      | `neobrutalist`                                      | Snappy cuts + `slide` / `whip-pan`       |
| Investigation / Case Study / Essay     | `sp-11-vox-archival-collage`                                  | `archival-paper`                                    | Gentle `dolly` + `wipe`                  |
| Algorithm / Math / Proof Walkthrough   | `sp-12-mathematical-manim`                                    | `manim-board`                                       | `autoFocusZoom: true` + `iris` / `fade`  |
| Data & Metrics Explainer               | `sp-02-data-explainer-pro`                                    | `dark-2026` or `swiss-light`                        | `push` + `blur-push`                     |
| System Architecture Breakdown          | `sp-16-system-architecture-blueprint`                         | `dark-2026`                                         | `dolly` + `wipe`                         |

## 2. One-World Consistency Rules

1. **Lock one skin per film**: Never mix `dark-2026` in Shot 1 with `archival-paper` in Shot 2 unless the script explicitly depicts a contrast ("before vs after").
2. **One reserved accent color**: Use the brand accent for focus rails, active cursors, and callout badges only — never spend it on decorative background clutter.
3. **WCAG contrast guard**: When overriding a Style Pack's default palette with a user brand color, maintain `>= 4.5:1` contrast between text and surface; keep code syntax tokens readable by choosing the closest light (`swiss-light` / `archival-paper`) or dark (`dark-2026` / `manim-board`) skin.
