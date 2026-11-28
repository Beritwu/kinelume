# Skill — Code walkthrough / terminal replay (S1)

> Knowledge document for a weak model. It contains **no runnable code, no path,
> no shell and no script**: every field the model fills is a typed parameter on a
> tool or a content component. The model never authors a component.
>
> Scope: **S1 only** (code walkthrough / terminal replay). The reference
> enumeration style (S4) is **not** covered here; it is a separate Skill the owner
> decides on later (see the node record
> `docs/construction/VM-FACTORY-001/FP40-skill-code-walkthrough-provisional.md`
> §14, deviation "scope narrowed to S1"). The partition and its evidence are in
> `docs/construction/VM-FACTORY-001/FP38-FIX-01/fix01-style-partition.md` §3–§4
> and are validated by `FP38-FIX-02` (S4 stands, so FP40 splits).

## Front matter

The machine-readable front matter names the frozen tools and the content
components this Skill may use. A check validates it against the frozen tool
registry and the registered content components (no tool or component outside the
registry may be named).

```skill-front-matter
{
  "id": "code-walkthrough",
  "partition": "S1",
  "title": "Code walkthrough / terminal replay",
  "requiredTools": ["create_shot", "update_shot", "list_shots", "set_time", "camera_move", "transition", "render", "validate"],
  "requiredComponents": ["content.code", "content.terminal"]
}
```

## 1. When to use this Skill

Use it when the lesson's **spine is a program being read and stepped through**,
or a **command session being replayed**. The corpus evidence for S1
(`fix01-style-partition.md` §3) is: `code` inlined by 25 of 40 sampled lessons;
`terminal` inlined by 6 of 40; 10 of those lessons also carry a formula and 13
also carry a diagram (the primary assignment still leans on the code spine).

Use it when:

- the material walks a reader through source code (write it, change it, explain a
  line), or
- the material shows what a command produced (a recorded run, its output and its
  exit code).

Do **not** use it when:

- an equation or a model definition drives the lesson (that is S2; its Skill is
  `FP41-skill-math-derivation-provisional`);
- a diagram or chart carries the explanation (that is S3; its Skill is
  `FP42-skill-diagram-chart-provisional`);
- an enumerated policy/API/field list carries the explanation (that is S4, **out
  of scope** here).

## 2. Shot structure for code explanation

A code-walkthrough lesson is a sequence of shots. Author the sequence with
`create_shot` / `update_shot`; the content components are addressed inside the
shot document — the model supplies parameters only. A working beat structure:

```text
1  context        one line: what the program must do          (text, no component)
2  read           the whole source, plainly visible           (content.code, plain)
3  type           a short run of the source being typed       (content.code, typing)
4  focus          the line(s) that matter, highlighted        (content.code, plain)
5  change         before/after of one edit                    (content.code, diff)
6  run            the recorded command and its output         (content.terminal)
7  result         the recorded output again, held longer      (content.terminal)
```

Rules for the structure:

- **One idea per shot.** If a shot would explain two edits, split it.
- **Show the run after the change.** A `diff` shot is followed by the
  `content.terminal` replay that shows the effect.
- **Keep identity stable across revisions.** Re-`update_shot` the same shot
  rather than creating a new one when only a parameter changes; each write
  advances the head, so pass the latest `headRevisionId` (Handbook
  `workflow.md` §1).
- The **figure requirement is host-side**: every lesson still ships the universal
  animated-figure element decided in `FP38-FIX-01` §2; this Skill does not author
  it.

## 3. Pacing and reading-time rules

- **Frame domain only.** Durations are `durationFrames` (integer ≥ 1); the project
  composition supplies fps/width/height. No wall-clock seconds are accepted by any
  tool parameter (Handbook `README.md` §4, AI-06).
- **Typing must finish inside the shot.** In `typing` mode the component reveals
  `typingRate` characters per frame. Budget at least `ceil(chars / typingRate)`
  frames for the typing, then add a hold.
- **Verify reading time with the host.** After `render` (`mode:"preview"`), use the
  Handbook's **reading-time** inspection evidence (`workflow.md` §4) to check a
  text-heavy shot holds long enough; the estimate is host-owned, never a parameter
  the model sets.
- **Hold the outcome.** A `content.terminal` replay of a failing command
  (`exitCode` non-zero) should be held long enough to read the exit code; the
  component shows it on screen.
- **Legibility.** Prefer `fontSize` 24 for a full-width code or terminal shot;
  the allowed range is 6–96 (see §4). Shrink only for a genuinely longer listing.

## 4. Component selection and parameter guidance

Only two components are in scope. Their **full parameter tables, fixed
vocabularies and caps live in `docs/handbook/content-components.md`** (the
Handbook is the source of truth); this Skill never restates a tool or schema
specification. What follows is selection guidance, not a duplicated spec.

### `content.code` — code display, typing, highlight, diff

Choose `mode`:

- `plain` — show the whole source, or the `lineRange` you want read.
- `typing` — reveal the source at `typingRate` characters per frame.
- `diff` — show an inline diff (`diff` lines of kind `context` / `add` /
  `remove`).

Guidance:

- `language` is one of the fixed ids (for example `python`, `typescript`, `bash`);
  an id outside the fixed list is refused as `CONTENT_PARAM_UNKNOWN_LANGUAGE`.
- `source` is display text; it is escaped and never evaluated. Keep it under the
  display-text cap and prefer short, single-idea snippets.
- `lineRange` is a 1-based, inclusive `{ start, end }` inside the source lines;
  `highlight` is a list of 1-based `{ startLine, endLine }` spans (within the
  source). A span outside the source is refused as `CONTENT_PARAM_STRUCTURE`.
- `typingRate` is characters per frame; the default is 2 and the allowed maximum
  is 200. Values near the maximum are unreadable — keep them small.
- `fontSize` defaults to 14 with an allowed range of 6–96.

### `content.terminal` — recorded evidence replay

Choose it to show what a command produced. Guidance:

- `entries` is a list of recorded `{ command, output, exitCode }`; the component
  **displays recorded evidence and never executes anything**. Put the real
  recorded output in `output` and the real recorded exit status in `exitCode`.
- A non-zero `exitCode` is shown on screen — use it to teach a failure.
- `command` is a single line and `output` is display text; both are capped (see
  the Handbook caps table). `typingRate` defaults to 4 and is capped at 200.
- Do **not** paste a live session; the output is data you recorded, not a process
  the model starts.

### Limit claims (machine-checked)

Every limit this Skill states is declared here in machine-readable form and
checked against the real FP37 schema (and the real named constants), so a claim
cannot drift from the schema value.

```skill-limit-claims
[
  { "kind": "param", "component": "content.code", "param": "typingRate", "field": "default", "value": 2 },
  { "kind": "param", "component": "content.code", "param": "typingRate", "field": "maximum", "value": 200 },
  { "kind": "param", "component": "content.code", "param": "source", "field": "maxLength", "value": 8000 },
  { "kind": "param", "component": "content.code", "param": "fontSize", "field": "maximum", "value": 96 },
  { "kind": "param", "component": "content.terminal", "param": "typingRate", "field": "default", "value": 4 },
  { "kind": "param", "component": "content.terminal", "param": "typingRate", "field": "maximum", "value": 200 },
  { "kind": "constant", "constant": "CONTENT_MAX_TERMINAL_ENTRIES", "value": 64 },
  { "kind": "constant", "constant": "CONTENT_MAX_TEXT_LENGTH", "value": 8000 }
]
```

### Worked parameter examples

Fully-formed, schema-valid parameter sets are in this directory:

- `examples/code-typing.json` — a `content.code` typing shot.
- `examples/code-diff.json` — a `content.code` diff shot.
- `examples/terminal-replay.json` — a `content.terminal` replay (one clean run
  and one failing run).

A test validates every example against the real FP37 schema (the
`validateContentComponentParams` validator in
`packages/core/src/frame-component/content-components.ts`); an example that names
an unknown language, exceeds a cap, smuggles a path, or carries an undeclared
field fails the test.

## 5. Procedure (ends with the Handbook self-check and revision loop)

Follow the frozen workflow: **author → preview → inspect → self-check → revise →
export** (Handbook `README.md` §2; the step-by-step reading is `workflow.md`).

1. **Author.** `create_shot` with a `durationFrames`; then `update_shot` to place
   the `content.code` and `content.terminal` parameters from §4. Use `set_time`
   to move the frame cursor. Optional motion (`camera_move`, `transition`) may be
   applied to the current shot.
2. **Preview.** `render` with `targetRef: "shot:<id>"`, `mode: "preview"`. The
   renderer is chosen by Core; never name one.
3. **Inspect.** Core produces inspection evidence (still / contact sheet / strip /
   crop / bbox / reading-time) addressed by hash (`workflow.md` §4).
4. **Self-check.** Read the bounded **DERIVED** review images delivered on the
   tool-result path (`workflow.md` §5, `review-images.md`) and compare them with
   the intent: is the highlighted line the right one? does the diff read cleanly?
   does the terminal replay show the recorded exit code? Use the reading-time
   evidence for pacing.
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

- `CONTENT_PARAM_MISSING` — supply the named required parameter.
- `CONTENT_PARAM_TYPE` — supply the declared scalar type.
- `CONTENT_PARAM_UNKNOWN_LANGUAGE` — use a language id from the fixed list.
- `CONTENT_PARAM_UNKNOWN_ENUM` — use a declared enum value.
- `CONTENT_PARAM_TEXT_TOO_LONG` — shorten the text to the documented cap.
- `CONTENT_PARAM_TOO_MANY` — send fewer list items (terminal entries, diff
  lines …).
- `CONTENT_PARAM_OUT_OF_RANGE` — bring the number inside its declared range.
- `CONTENT_PARAM_PATH` / `CONTENT_PARAM_SCRIPT` — the value smuggled a path or
  code into a token field; supply a declared value instead.
- `CONTENT_PARAM_UNDECLARED` — remove the unknown field.
- `CONTENT_PARAM_STRUCTURE` — fix the nested value (a line range or highlight
  span outside the source, a mismatched shape).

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
- The Skill builds **no tools of its own** (ACR-MF002-44 / ACR-MF002-12: a Skill
  must not build its own small factory). It names only the frozen tools and the
  registered `content.code` / `content.terminal` components.
- The single FFmpeg call point is kinocut (I-13); this Skill adds no call site and
  no export machinery.
