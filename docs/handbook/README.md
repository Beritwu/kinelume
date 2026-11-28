# Master Handbook — entry page

> **Progressive disclosure.** This page is the entry: read it first. Each tool,
> the workflow, the content components, the error table and the "does not exist"
> list load on demand. This is the **FINAL** handbook (FP39, node document
> `docs/construction/VM-FACTORY-001/FP39-master-handbook.md`). Every section
> describes behaviour that exists in the repository; there are no PENDING
> markers.

## 1. What the factory is

The factory is an empty, general video-production pipeline driven by a weak
model through a **frozen, typed tool surface**. The model fills typed parameters;
it never writes code, paths or shell. One browser composition host (Remotion)
renders; kinocut is the sole FFmpeg call point; project state lives in one
Project truth (Project Store + Revision + CAS + provenance).

The model sees exactly **9 tools**. Everything else — renderer choice, id
minting, document admission, export, probing, inspection-evidence generation and
review-image derivation — is decided by Core.

## 2. The fixed workflow

```
author → preview → inspect → self-check (review images) → revise → export
```

| Step                       | Tool(s) / mechanism                                                                                                      | State     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------- |
| author                     | `create_shot`, `update_shot`, `set_time`, `camera_move`, `transition`                                                    | available |
| preview                    | `render` (`mode:"preview"`)                                                                                              | available |
| inspect                    | inspection evidence (still / contact sheet / strip / crop / bbox / reading-time), produced by Core and addressed by hash | available |
| self-check (review images) | bounded DERIVED review images on the result path; raw/hot frames never cross MCP                                         | available |
| revise                     | `update_shot` + the author tools                                                                                         | available |
| export                     | `render` (`mode:"export"`, kinocut, atomic publish + receipt)                                                            | available |

The step-by-step reading, including how to read typed errors and when to stop,
is in [workflow.md](./workflow.md).

## 3. The nine frozen tools

The surface is frozen at 9 family-level, renderer-neutral tools (S1/S2 of
`docs/construction/ARCHITECTURE.md` §6, narrowed by ACR-002 / N08-01-FIX-01).
Load the page for the tool you need.

| Group             | Tool          | Page                                           |
| ----------------- | ------------- | ---------------------------------------------- |
| project-lifecycle | `create_shot` | [tools/create_shot.md](./tools/create_shot.md) |
| project-lifecycle | `update_shot` | [tools/update_shot.md](./tools/update_shot.md) |
| project-lifecycle | `list_shots`  | [tools/list_shots.md](./tools/list_shots.md)   |
| project-lifecycle | `set_time`    | [tools/set_time.md](./tools/set_time.md)       |
| motion-primitive  | `camera_move` | [tools/camera_move.md](./tools/camera_move.md) |
| motion-primitive  | `transition`  | [tools/transition.md](./tools/transition.md)   |
| knowledge-recipe  | `find_recipe` | [tools/find_recipe.md](./tools/find_recipe.md) |
| gate-render       | `validate`    | [tools/validate.md](./tools/validate.md)       |
| gate-render       | `render`      | [tools/render.md](./tools/render.md)           |

Every call carries an explicit session context in `_meta`:
`{ projectId, headRevisionId, currentShotId? }`. There is no model-visible attach
step; the project is bootstrapped by the host. A call with a missing/blank
identity, a reserved shared identity, an unknown project, or a stale head fails
closed before any dispatch.

## 4. Size and shape of parameters

- Frame-domain only: durations are `durationFrames` (integer ≥ 1); the project
  composition supplies fps/width/height. No wall-clock seconds are accepted by
  any tool parameter (AI-06).
- Closed enums: `camera_move.direction`, `transition.kind`, `easing`,
  `render.mode`, `render.renderer`, `update_shot.op`.
- The renderer is never a tool name; it is only the optional `render.renderer`
  enum value.

### 4.1 Parameter domains (FP08)

Each capability family fixes a **measurable semantic**: what its enum values
visibly do, and how the model's frame input becomes a render-time frame range
(FP08). The rules are:

- `camera_move.direction` is the closed enum `push | pull | orbit | dolly |
follow`. This set **equals** the registry-resolvable `camera.move` direction
  set — the former `track` member was removed because the runtime never had it.
  `orbit` translates the subject horizontally; `push`/`pull` change its scale;
  `dolly`/`follow` move it distinctly. A direction outside the enum is refused
  at the tool boundary as `invalid-arguments`, never deep in the adapter.
- `camera_move.amount` is an **optional** ratio bounded to `[0, 1]`; when omitted
  the registry default is `0.5`. An out-of-range `amount` is refused as
  `invalid-arguments`.
- `durationFrames` is frame-domain (`integer ≥ 1`) for every authoring tool.
- Second→frame conversion (used when a shot-relative/second-domain time is
  supplied through `update_shot.patch.time`, not as a tool parameter) converts
  through the Shot fps and **rejects a non-integral frame result** rather than
  rounding silently; the resolved range is anchored at the Shot's `startFrame`
  and must stay inside the Shot. An invalid time is rejected by `validation_failed`
  before any render.

The FP08 measurable anchors (a scale ratio, a horizontal centroid displacement or
a luminance delta measured between two named frames of the composition) are
**host-owned data consumed by the verifier** — they are not a model-visible
field, and the model never sets a threshold (AI-20).

### 4.2 Content components (FP37)

The six typed, frame-pure content components (`content.code`, `content.terminal`,
`content.chart`, `content.architecture`, `content.image`, `content.css3d`) and
their exact parameter tables, fixed vocabularies and caps are in
[content-components.md](./content-components.md). The model supplies parameters
only; a component never accepts code, HTML or a path.

### 4.3 Motion Scene (FP52 + FP53 + Scene Studio)

A shot can also carry a **Motion Scene** — a pure-data document with layers,
parent transforms and keyframed motion — through the same `update_shot` tool as
one closed `motion.scene` invocation. The document form, the reference form, the
stable-id and 3-way AI landing merge rules, L1 coexistence with `content.*`,
`vcg.*`, `camera.move`, `transition`, and `narration.speak`, the 256 KiB cap,
the typed refusals, the marker read-back, and CAS reachability GC (`FP53`) are in
[motion-scene.md](./motion-scene.md) and [cas-gc.md](./cas-gc.md).

## 5. What does not exist (do not attempt)

See [non-existent.md](./non-existent.md). In short: arbitrary code, raw paths,
shell, network and direct provider calls do not exist and must not be attempted.
There is no tool for them and no parameter that reaches them.

## 6. Errors

Every error code the tools and the review-image transport can return, with its
corrective action, is in [errors.md](./errors.md). Read the machine `code`, not
the message.

## 7. Review images

A weak model self-checks by looking at **bounded, DERIVED** review images
(contact sheet / strip / crop) on the result path. The caps, the MIME allowlist,
the identity binding and the text-only degradation path are in
[review-images.md](./review-images.md). Raw and hot frames never cross the
JSON/MCP boundary.

## 8. How this handbook is kept accurate

`handbookMatchesSchemas()` (in `apps/mcp-server/src/handbook/`) checks the
machine-readable blocks on these pages against the real frozen schemas and the
real error-code vocabularies. Drift fails a test: a documented parameter (or a
content-component parameter) that is absent from a schema fails, a documented
tool name absent from the tool list fails, a review-image cap that disagrees with
`REVIEW_IMAGE_LIMITS` fails, and an undocumented error code fails. The final
version additionally contains zero PENDING markers (asserted by the test).
