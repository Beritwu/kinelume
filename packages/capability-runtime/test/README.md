# `@motion/capability-runtime` test harness — known-good / known-bad scenarios

> Node: `N03-07-capability-runtime-test-harness` (N03 major-node closing node).
>
> This file is the single inventory of the scenarios the N03 capability runtime
> is known to handle (positive) or must reject fail-closed (negative). It exists
> so a future Agent can extend coverage without re-deriving scenarios (node doc
> §6.3/§11.3). Each item names the detailed node that owns the underlying
> contract.

## Commands

```
pnpm --filter @motion/capability-runtime test              # unit tests (N03-01..06)
pnpm --filter @motion/capability-runtime test:integration   # this node's end-to-end suite
```

`test:integration` is the reusable regression entry point for downstream nodes
(N05, N08) and N09 audits (node doc §9). Its exit code and raw stdout counts are
the reproducible evidence for the N03 proof.

## Layout

| Path | Scope |
|---|---|
| `src/**/*.test.ts` | per-contract unit tests (N03-01 manifest, N03-06 escape hatch) |
| `test/manifest/…`, `test/primitives/…`, `test/patterns/…`, `test/resolution/…`, `test/recipes/…` | per-node unit tests (N03-01..05) |
| `test/integration/capability-runtime.e2e.test.ts` | composed end-to-end flows + known-bad re-verification |

## Known-good scenarios (positive)

| # | Scenario | Owner |
|---|---|---|
| G1 | The built-in static manifest passes `validateManifestAtStartup` with one `primitive` + one `pattern` entry | N03-01 |
| G2 | `registerBuiltinPrimitives()` registers `camera.move` / `transition` through the manifest gate | N03-02 |
| G3 | `registerBuiltinPatterns()` registers `camera.push-transition` (composing the two Primitives) through the manifest gate | N03-03 |
| G4 | A legal Primitive-level `CapabilityInvocation` resolves to `resolvedKind: "primitive"` | N03-04 |
| G5 | A legal Pattern-level `CapabilityInvocation` resolves to `resolvedKind: "pattern"` | N03-04 |
| G6 | A mixed primitive+pattern batch resolves in submission order and is written once through the N02-06 Project Command API, persisting both rows in the real SQLite store | N03-04 + N02-06 |
| G7 | `findRecipe` returns indexed Recipe metadata (pinned `revision`, CAS-lite `contentRef`) as data, never a tool function; no `create_*` export exists | N03-05 |
| G8 | A typed, app-only escape hatch registers and `listEscapeHatches()` reports `visibility: "app"` for every entry | N03-06 |
| G9 | Registered escape hatches never appear in the mock model-visible tool table | N03-06 (evidence for N08-05) |

## Known-bad scenarios (must fail closed)

| # | Scenario | Owner |
|---|---|---|
| B1 | A batch whose second invocation is invalid rejects the whole batch and writes nothing (all-or-nothing) | N03-04 |
| B2 | A Pattern override outside the whitelist (`0.durationInFrames`) is rejected | N03-03/N03-04 |
| B3 | A v1 `DEFER` renderer (`blender`) escape-hatch registration is refused and leaves the registry unchanged | N03-06 |
| B4 | A manifest containing a duplicate `id` fails startup validation and exposes no entries | N03-01 |

## Notes

- Every sample used here is a **contract self-check sample**, not product
  content: the Primitive/Pattern/Recipe sets are not a commitment to a final
  library, and no `create_*` black-box tool set is implied (ARCHITECTURE.md §2.2
  AI-08; node doc §8).
- The end-to-end suite uses a real, migrated SQLite store via the N02-07
  `@motion/test-support` harness and a real N02-06 `createProjectCommandApi`
  write channel — it is not an all-mock test (node doc §4 HARD precondition).
- DEFER/REJECT renderers (e.g. `blender`, `manim`, WebGPU) appear only in
  negative cases; no scaffold hints at future default support (node doc §8).
