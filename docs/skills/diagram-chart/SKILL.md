# Skill — Diagram / chart visual explanation (S3)

> Knowledge document for a weak model. It contains **no runnable code, no path,
> no shell and no script**: every field the model fills is a typed parameter on a
> tool or a content component. The model never authors a component.
>
> Scope: **S3 only** (visual explanation — diagram & chart, with the animated
> figure as its universal inline element). The node's two provisional halves —
> architecture diagram and chart — are **merged** into this one Skill: 11 of the
> 12 chart lessons also carry a diagram, and both share one know-how (a figure
> carries the narrative, its pacing and progressive reveal, label legibility and
> figure-to-narration alignment). The merge and its basis are in
> `docs/construction/VM-FACTORY-001/FP38-FIX-01/fix01-style-partition.md` §4
> ("FP42 … merged") and `docs/construction/VM-FACTORY-001/FP38-FIX-02/fix02-conclusion.md`
> §4 (the merge is unchanged by the validated S4 split). The partition and its
> evidence are in `FP38-FIX-01` §2–§4; the location choice is recorded in the node
> record `docs/construction/VM-FACTORY-001/FP42-skill-diagram-chart-provisional.md`
> §14.

## Front matter

The machine-readable front matter names the frozen tools and the content
components this Skill may use. A check validates it against the frozen tool
registry and the registered content components (no tool or component outside the
registry may be named).

```skill-front-matter
{
  "id": "diagram-chart",
  "partition": "S3",
  "title": "Diagram / chart visual explanation",
  "requiredTools": ["create_shot", "update_shot", "list_shots", "set_time", "camera_move", "transition", "render", "validate"],
  "requiredComponents": ["content.chart", "content.architecture"]
}
```

## 1. When to use this Skill

Use it when the lesson's **spine is a figure carrying the explanation** — an
**architecture diagram** (boxes and arrows: a system, a flow, a data path) or a
**chart** (typed series on an axis: a trend, a comparison, a distribution).

The corpus evidence for S3 (`fix01-style-partition.md` §3) is: a `diagram`
inlined by 18 of 40 sampled lessons and a `chart` by 12 of 40; 11 of those 12
chart lessons also carry a diagram, which is why the two are one style. A
`figure` (an animated figure id resolving to an animation) is a **universal
production element**, not a style discriminator: it appears in every style and is
produced host-side (see §2).

Use it when:

- the material explains a structure or a relationship by drawing it (nodes with
  labelled edges), or
- the material explains a quantity by plotting it (one or more typed series
  against an axis).

Do **not** use it when:

- source code is read and stepped through (that is S1; its Skill is
  `code-walkthrough`);
- an equation or a model definition drives the lesson (that is S2; its Skill is
  `FP41-skill-math-derivation-provisional`);
- an enumerated policy/API/field list carries the explanation (that is S4, out
  of scope here).

## 2. Shot structure for a figure lesson

A diagram/chart lesson is a sequence of shots. Author the sequence with
`create_shot` / `update_shot`; the figure is addressed inside the shot document
as one of the two content components — the model supplies parameters only. A
working beat structure:

```text
1  context       one line: what the figure will show              (text, no component)
2  establish     the whole figure, plainly visible               (content.architecture / content.chart)
3  reveal        the same figure with one more node/edge         (content.architecture, one increment)
4  reveal        the same figure with one more node/edge         (content.architecture, one increment)
5  emphasise     the completed figure, labels legible            (content.architecture / content.chart)
6  quantify      the same data as a chart on an axis             (content.chart)
7  hold          the figure held long enough to read             (same component, longer duration)
```

Rules for the structure:

- **One idea per shot.** Each `reveal` shot adds **exactly one** node/edge (or one
  series) to the previous typed description; growing the description in small
  increments is what makes the reveal read as progressive.
- **Reveal by re-describing, never by animating.** The components are frame-pure:
  they render the same pixels for the same parameters and frame number. Progressive
  reveal is authored as a **sequence of shots**, each carrying the next increment
  of the typed node/edge list or series — not as a per-frame animation inside one
  shot.
- **Diagram first, chart second (when both are used).** Show the structure, then
  plot the quantities it carries, so the chart's series reuse the node names the
  reader has already seen.
- **Keep identity stable across revisions.** Re-`update_shot` the same shot rather
  than creating a new one when only a parameter changes; each write advances the
  head, so pass the latest `headRevisionId` (Handbook `workflow.md` §1).
- The **figure requirement is host-side**: every lesson still ships the universal
  animated-figure element decided in `FP38-FIX-01` §2; this Skill does not author
  it.

## 3. Pacing and reading-time rules

- **Frame domain only.** Durations are `durationFrames` (integer ≥ 1); the project
  composition supplies fps/width/height. No wall-clock seconds are accepted by any
  tool parameter (Handbook `README.md` §4, AI-06).
- **Reveal one step at a time, then hold.** A short `reveal` shot per increment,
  then a longer `hold` shot at the end. A figure that never changes for the whole
  lesson becomes a long static segment: the advisory anti-PPT check **`M9`**
  flags it (see the check claims in §4) — progressive reveal is what keeps the
  motion above that threshold.
- **Land each reveal on its narration.** When the figure is narrated, a reveal
  should arrive on the word that introduces the node/edge or series; the advisory
  word-landing check **`M12`** judges that alignment against the frame's anchors.
- **Budget the reveal inside the shot.** Each increment must fit its
  `durationFrames`; a reveal that would run past the shot is refused (Handbook
  `workflow.md` §2). The delivery check **`D6`** is fail-closed when the exported
  artifact's duration deviates from the declared spec by more than one frame, so
  the sum of the reveal shots must land on the declared frame count.
- **Verify reading time with the host.** After `render` (`mode:"preview"`), use
  the Handbook's **reading-time** inspection evidence (`workflow.md` §4) to check
  a text-dense chart or a label-heavy diagram holds long enough; the estimate is
  host-owned, never a parameter the model sets.
- **Look at the figure, not at numbers.** Self-check reads the bounded **DERIVED**
  review images (a contact sheet / strip / crop) delivered on the tool-result path
  (`workflow.md` §5, `review-images.md`); the model compares the rendered figure
  with its intent.

## 4. Component selection and parameter guidance

Only two components are in scope. Their **full parameter tables, fixed
vocabularies and caps live in `docs/handbook/content-components.md`** (the
Handbook is the source of truth); this Skill never restates a tool or schema
specification. What follows is selection guidance, not a duplicated spec.

### Reducing a concept to a typed description

- **Architecture diagram → typed nodes + edges.** Reduce the concept to labelled
  **nodes** (`{ id, label, x, y, width, height }`) and **edges**
  (`{ from, to, label? }`) on a bounded plane. Every edge endpoint (`from`/`to`)
  must reference a **declared** node `id`; an endpoint that names an undeclared id
  is refused as `CONTENT_PARAM_STRUCTURE`. Keep the node `x`/`y`/`width`/`height`
  an integer layout so boxes do not overlap on the plane.
- **Chart → typed series on an axis.** Reduce the quantity to typed **series**
  (`{ name, values, color? }`) plus an **axis** (`{ xLabel, yLabel, min?, max? }`).
  `values` are finite numbers (one per category or per time step); keep all
  series the same length so they share the axis. `chartType` is a member of the
  fixed list; an id outside it is refused as `CONTENT_PARAM_UNKNOWN_CHART_TYPE`.

### `content.chart` — typed series on an axis

Choose `chartType`:

- `bar` — compare discrete categories.
- `line` — show a trend over an ordered axis (prefer when the x-axis is time).
- `pie` — show a composition (use one series only).

Guidance:

- `series` is a list of `{ name, values, color? }`; `name` is a short label and
  `color` is optional. Keep the series count small — every extra series costs
  reading time.
- `axis` is `{ xLabel, yLabel, min?, max? }`; set `min`/`max` to a bounded,
  meaningful range rather than leaving the axis to auto-scale to an outlier.
- `width`/`height` are bounded output-plane dimensions; keep the chart large
  enough that a legend stays legible.

### `content.architecture` — typed nodes/edges rendered as SVG

Guidance:

- `nodes` is a list of `{ id, label, x, y, width, height }`; `id` is a stable
  token, `label` is the short display text shown in the box.
- `edges` is a list of `{ from, to, label? }`; every endpoint must reference a
  declared node id. An unlabelled edge is fine for a plain flow; label an edge
  only when the relationship's kind matters.

### Label legibility rules (tied to checks the Handbook exposes)

The two components draw labels in the host's fixed label style — there is **no
per-label font knob**. Legibility is therefore a layout decision:

- **Keep a label inside its box.** A `content.architecture` node's label is drawn
  inside its `{ width, height }`; a label longer than the box overflows. Keep
  labels short (a few words) and enlarge the box rather than shrinking text.
- **Confirm with the bounding-box evidence.** The Handbook exposes a **bbox**
  inspection evidence (host layout bounding boxes drawn as an overlay,
  `workflow.md` §4); check that each label's box sits inside its node box before
  export.
- **Keep a chart legend short.** A chart's reading load is its labels plus its
  series names; use the **reading-time** evidence to confirm a dense chart holds
  long enough, and drop a series whose name and values the narration does not
  need.
- **Re-check on the review image.** Open the delivered contact sheet (a bounded
  DERIVED review image, `workflow.md` §5) and confirm every label is readable at
  the delivered resolution.

### Limit claims (machine-checked)

Every limit this Skill states is declared here in machine-readable form and
checked against the real FP37 schema (and the real named constants), so a claim
cannot drift from the schema value.

```skill-limit-claims
[
  { "kind": "param", "component": "content.chart", "param": "width", "field": "maximum", "value": 4096 },
  { "kind": "param", "component": "content.chart", "param": "height", "field": "maximum", "value": 4096 },
  { "kind": "param", "component": "content.chart", "param": "assetsLoaded", "field": "default", "value": true },
  { "kind": "param", "component": "content.architecture", "param": "width", "field": "maximum", "value": 4096 },
  { "kind": "param", "component": "content.architecture", "param": "assetsLoaded", "field": "default", "value": true },
  { "kind": "constant", "constant": "CONTENT_MAX_SERIES", "value": 8 },
  { "kind": "constant", "constant": "CONTENT_MAX_POINTS_PER_SERIES", "value": 256 },
  { "kind": "constant", "constant": "CONTENT_MAX_NODES", "value": 64 },
  { "kind": "constant", "constant": "CONTENT_MAX_EDGES", "value": 128 },
  { "kind": "constant", "constant": "CONTENT_MAX_DIMENSION", "value": 4096 }
]
```

### Check claims (machine-checked)

Every **measurable check** this Skill relies on is declared here by its real
Verifier check id and checked against the registered check-id set, so the Skill
cannot cite a check that does not exist. `clean` is never an approval
(Handbook `tools/validate.md`).

```skill-check-claims
[
  { "checkId": "P1", "purpose": "identical figure parameters render identical per-frame hashes (the figure is frame-pure)" },
  { "checkId": "M9", "purpose": "a shot held with no reveal becomes a static segment (advisory anti-PPT); reveal progressively" },
  { "checkId": "M12", "purpose": "a reveal must land on its narration word within tolerance (advisory figure-to-narration alignment)" },
  { "checkId": "D6", "purpose": "the exported artifact duration must land within one frame of the declared spec" }
]
```

### Worked parameter examples

Fully-formed, schema-valid parameter sets are in this directory:

- `examples/chart-bar.json` — a `content.chart` bar chart (a comparison).
- `examples/chart-line.json` — a `content.chart` line chart (a trend).
- `examples/architecture-diagram.json` — a `content.architecture` node/edge
  diagram.

A test validates every example against the real FP37 schema (the
`validateContentComponentParams` validator in
`packages/core/src/frame-component/content-components.ts`); an example that names
an unknown chart type, exceeds a cap, smuggles a path, or carries an undeclared
field fails the test.

## 5. Procedure (ends with the Handbook self-check and revision loop)

Follow the frozen workflow: **author → preview → inspect → self-check → revise →
export** (Handbook `README.md` §2; the step-by-step reading is `workflow.md`).

1. **Author.** `create_shot` with a `durationFrames`; then `update_shot` to place
   the `content.chart` or `content.architecture` parameters from §4. Use `set_time`
   to move the frame cursor. Optional motion (`camera_move`, `transition`) may be
   applied to the current shot.
2. **Preview.** `render` with `targetRef: "shot:<id>"`, `mode: "preview"`. The
   renderer is chosen by Core; never name one.
3. **Inspect.** Core produces inspection evidence (still / contact sheet / strip /
   crop / bbox / reading-time) addressed by hash (`workflow.md` §4).
4. **Self-check.** Read the bounded **DERIVED** review images delivered on the
   tool-result path (`workflow.md` §5, `review-images.md`) and compare them with
   the intent: is every node's label inside its box? does the edge list match the
   concept? does the chart's axis read correctly? Use the reading-time evidence
   for pacing and the bbox overlay for label legibility.
5. **Revise.** `update_shot` with the latest `headRevisionId`; re-`render` preview
   and re-check. Loop steps 2–5 until the self-check passes.
6. **Export.** When the self-check passes, `render` with `mode: "export"`. The
   export goes through kinocut atomically and returns a receipt whose
   `declaredDocumentRef` and `executedDocumentRef` must be equal.
7. **Gate.** `validate` checks the produced artifact against the frozen surface
   before delivery.

This procedure **references the Handbook tools by name and duplicates none of
their specifications**: for a tool's parameters, limits, quotas and errors, read
its page under `docs/handbook/tools/`; for the component parameter tables read
`docs/handbook/content-components.md`; for the error table read
`docs/handbook/errors.md`.

## 6. Failure guidance — typed errors and when to stop

Read the machine `code` (or, for `render`, the `reason`), never scrape the
message text (Handbook `errors.md` §9).

Content-component parameter refusals (Handbook `errors.md` §11) — fix the named
path and retry:

- `CONTENT_PARAM_MISSING` — supply the named required parameter (a chart needs
  `series` and `axis`; a diagram needs `nodes` and `edges`).
- `CONTENT_PARAM_TYPE` — supply the declared scalar type.
- `CONTENT_PARAM_UNKNOWN_CHART_TYPE` — use `bar`, `line` or `pie`.
- `CONTENT_PARAM_UNKNOWN_ENUM` — use a declared enum value.
- `CONTENT_PARAM_TEXT_TOO_LONG` — shorten the text to the documented cap.
- `CONTENT_PARAM_TOO_MANY` — send fewer list items (series, points per series,
  nodes, edges).
- `CONTENT_PARAM_OUT_OF_RANGE` — bring the number (a dimension, an axis bound)
  inside its declared range.
- `CONTENT_PARAM_PATH` / `CONTENT_PARAM_SCRIPT` — the value smuggled a path or
  code into a token field; supply a declared value instead.
- `CONTENT_PARAM_UNDECLARED` — remove the unknown field.
- `CONTENT_PARAM_STRUCTURE` — fix the nested value: an edge endpoint that names
  an undeclared node id, a node missing one of `id`/`label`/`x`/`y`/`width`/
  `height`, or a non-finite series value.

Tool and workflow errors:

- `stale-revision` — recoverable: re-read the head and retry with the current
  `headRevisionId`.
- `invalid-arguments` / `validation_failed` — fix the JSON paths the message
  names.
- `FRAME_INDEX_OUT_OF_RANGE` / `FRAME_EXTRACTION_FAILED` /
  `EVIDENCE_DECODE_FAILED` / `EVIDENCE_OUTPUT_LIMIT` — an inspection-evidence
  problem; correct the named input (a valid index, fewer frames) and retry.

**Stop and report** (do not improvise a workaround) on:
`EXPORT_EXECUTED_DOCUMENT_MISSING`, `EXPORT_EXECUTED_DOCUMENT_MISMATCH`,
`unknown-tool`, `unknown-error`, `unregistered-kind`, `adapter-unavailable`, and
`capability-family-unavailable` (Handbook `workflow.md` §9). A harness-style
render step is never production proof.

## 7. Boundary statement

- This Skill contains **no code, no path, no shell and no script for the model to
  run**. Every fence in this document is a machine-readable data block or a
  structural diagram in plain text — never an executable language.
- The model **fills typed parameters only**; it never authors a component, never
  chooses a renderer, and never touches the filesystem or the network.
- The Skill builds **no tools or components of its own** (ACR-MF002-44 /
  ACR-MF002-12: a Skill must not build its own small factory). It names only the
  frozen tools and the registered `content.chart` / `content.architecture`
  components; the animated figure is a host-side universal element it does not
  author.
- It writes **no HTML, no SVG source, no script and no path**: the architecture
  diagram is a typed node/edge description the component renders on the existing
  SVG path, never model-authored markup.
- The single FFmpeg call point is kinocut (I-13); this Skill adds no call site and
  no export machinery.
