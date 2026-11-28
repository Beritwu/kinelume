# `@motion/mcp-server` Tool Surface — Frozen Contract (N08-01, narrowed by N08-01-FIX-01)

> Internal contract note (not a `docs/construction/` document). It records the
> authoritative decision that resolves the tool-count discrepancy in
> `docs/research/motion-mcp-arch-review/15-mcp-tool-surface.md` §5.1, and the
> subsequent narrowing that `ACR-002` (`APPROVED WITH REVISED RESOLUTION`) drove.

## Current frozen surface: exactly 9 V1 capabilities

`ARCHITECTURE.md` §2.1 AI-04 freezes a **ceiling** of `≤ 约 16` family-level
tools. That ceiling is an upper bound, **not** a required exact count.

`N08-01` initially froze 16 tools. `ACR-002` found that most of those tools have
**no downstream Runtime** — the frozen Core/Capability/Verifier surfaces cannot
accept them without the Gateway inventing business logic (forbidden by AI-02 and
`16-ui-project-state-boundary.md` `R-S1`). The approved revised resolution is to
**narrow the surface to the capabilities whose Runtime actually exists in V1**,
rather than expose "contractual but runtime-absent" fake capabilities, and to
drop `create_shot.intent`.

`N08-01-FIX-01` applies that narrowing (see
`docs/construction/proof/N08-01-FIX-01.md`). No new capability family is added,
and `N03` is untouched.

| Group (`ToolGroup`)     | Tools                                                  | Count |
| ----------------------- | ------------------------------------------------------ | ----- |
| `project-lifecycle` (A) | `create_shot`, `update_shot`, `list_shots`, `set_time` | 4     |
| `motion-primitive` (B)  | `camera_move`, `transition`                            | 2     |
| `knowledge-recipe` (C)  | `find_recipe`                                          | 1     |
| `gate-render` (D)       | `validate`, `render`                                   | 2     |
| **Total**               |                                                        | **9** |

**Withheld until their Runtime lands** (not exposed, per ACR-002): the six
Runtime-less motion primitives `animate_transform`, `animate_text`, `animate_ui`,
`animate_character`, `particle_field`, `apply_effect`, and the Runtime-less
`compose_recipe`. The tool surface grows with the capability families; it must
never advertise one that does not exist.

`create_shot.intent` was **removed**: the canonical `Shot`
(`packages/protocol/schema/shot.schema.json`, `additionalProperties:false`) has no
field to store it, and a field that is seen then discarded must not be
advertised. `CreativeIntent` / `intentRef` wait for a canonical contract after
66/66.

## The historical 17-vs-16 arithmetic error and its resolution

`15` §5.1 stated the target is `≤ 约 16` and then summed the draft groups as
`A5 + B8 + C2 + D2` = **17**, not 16. `ARCHITECTURE.md` §6 required `N08-01` to
resolve the error (not copy it). `N08-01` did so by folding the standalone
`remove_shot` tool into `update_shot` as a discriminated `op` field:

- `op` is a closed enum `["patch", "remove"]` with `default: "patch"`.
- `op: "patch"` (or absent) **requires** `patch`.
- `op: "remove"` **must not** carry `patch`.

That merge is retained under the narrowed 9-tool surface. The `op` semantics are
still enforced by the `update_shot` schema.

## Frozen invariants (`ARCHITECTURE.md` §6 S1–S4, as narrowed by ACR-002)

- **S1 — count.** Exactly 9 tools (`TOOL_SURFACE_SIZE`), independent of the
  number of renderers or recipes; the `≤ 约 16` ceiling is an upper bound.
  Enforced by `inspectToolSurface`.
- **S2 — names.** No tool name contains a renderer name, an action variant, or a
  recipe name. The forbidden-renderer regex is
  `remotion|canvas|skia|ffmpeg|hyperframes|svg|three|blender|manim`
  (case-insensitive). A renderer id is legal **only** as a `render.renderer`
  enum value.
- **S3 — L3 retrieval only.** Shot Recipe knowledge is reachable only through
  `find_recipe`; no recipe is ever a tool. The N03-05 built-in recipe ids
  (`product-hero-reveal`, `soft-title-intro`) are asserted absent.
- **S4 — dangerous capability hidden.** No un-typed/free-payload entry point
  (`motion.execute`, `execute`, `run_arbitrary`, …) exists. The visibility
  enforcement below (N08-05) keeps every out-of-main-table / dangerous tool
  model-invisible (`visibility: ["app"]`).

## Escape-hatch visibility enforcement (N08-05)

`apps/mcp-server/src/tools/visibility.ts` implements `ARCHITECTURE.md` §3 `I-1`
(阻断级) and §6 S4:

- `enforceVisibility(descriptor)` is the policy: a tool is model-visible **iff**
  it is a member of the frozen 9-tool main table **and** is not a dangerous
  capability; everything else is forced to `["app"]`.
- `modelVisibleTools()` is the enforced `tools/list` payload; with the frozen
  registry it returns exactly the 9 tools.
- `assertVisibilityEnforced()` / `inspectVisibility()` fail closed on a
  dangerous or out-of-main-table descriptor that is _declared_ model-visible.
- `scanToolDefinitionSources()` / `scanToolDefinitionDirectory()` is the
  CI-runnable static check: every tool definition (a source containing
  `inputSchema`) that carries a danger marker (`exec`/`eval`/`arbitrary`/
  `script`, matched by identifier segment) must declare `visibility: ["app"]`,
  or the scan fails and names the file.

**V1 retains zero app-only escape hatches.** `15` §5.1 realizes the L1 engine
escape hatch as the model-visible, typed `render` tool (`renderer` enum), which
is already in the frozen 9; N03-06's `BUILTIN_ESCAPE_HATCHES` declaration is not
auto-registered (execution belongs to the N04/N05 adapters). So
`APP_ONLY_ESCAPE_HATCH_ENTRIES` is the explicit empty set and
`assertNoAppOnlyEscapeHatches()` is the node §6.3 empty-set assertion. If an
app-only escape hatch is ever retained, `tools/escape-hatch/gate.ts` requires all
of: `visibility: ["app"]`, an N08-02 translator for the call (no direct-execution
bypass), and an explicit opt-in (default off) plus allow-list entry.

## Where each tool's parameter vocabulary comes from

The tool surface is the **contract**; N08-02 translates calls to Core Commands.
Parameter names are taken verbatim from node §6. Closed enum domains that were
already frozen upstream are mirrored (not re-derived).

| Parameter                              | Closed domain                                                                  | Source                                                   |
| -------------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------- |
| `easing` (`camera_move`, `transition`) | `linear, easeIn, easeOut, easeInOut, spring, backOut, elasticOut, cubicBezier` | mirror of `packages/protocol/schema/easing.schema.json`  |
| `render.renderer`                      | `canvas, remotion`                                                             | mirror of N05-03 `CORE_RENDERER_IDS`                     |
| `camera_move.direction`                | `push, pull, orbit, dolly, follow, track`                                      | node §6 table (superset of the N03-02 sample enum)       |
| `transition.kind`                      | `fade, slide, wipe, dissolve`                                                  | N03-02 built-in `transition` sample (`style` vocabulary) |
| `update_shot.patch` fields             | `order, time, renderer, capability, escapeHatch, acceptance, provenance`       | N02-06 `UpdateShotPatch` (N02-01 `shot.schema.json`)     |

`find_recipe` uses a single free-text `query` (node §6); the richer structured
N03-05 `RecipeQuery` filters (`category`/`tags`/`energy`/`freeText`) are a
gateway-side concern (N08-02) and are deliberately not exposed as extra tool
parameters here.

## Layout

```
apps/mcp-server/src/tools/
  contract.ts            # types + frozen vocabularies/constants
  schema-validator.ts    # dependency-free JSON Schema (draft 2020-12 subset) validator + structural self-check
  schemas/<tool>.ts      # one JSON-Schema descriptor per tool (name + description + inputSchema + _meta.ui.visibility)
  registry.ts            # aggregation, listTools()/toolsListResponse(), freeze check
  visibility.ts          # N08-05 visibility policy + fail-closed source scan
  escape-hatch/          # N08-05 app-only escape-hatch entries + opt-in gate (empty set in V1)
  index.ts               # public re-exports
  *.test.ts              # node §10 tests
```

Every descriptor is JSON-serializable data (no functions, no code execution
channel); `json-roundtrip` is asserted in the tests, so the surface is
language-neutral per `ARCHITECTURE.md` §2.2 AI-05.
