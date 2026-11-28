# `validate`

> Loaded on demand. Part of the [Master Handbook](../README.md). Group:
> gate-render. Source of truth: `apps/mcp-server/src/tools/schemas/validate.ts`.

## Purpose

Run the deterministic verifier against a target reference and return the
check-registry entries with their raw confidence. A clean check is **not** an
approval (`clean ≠ approval`, AI-14).

An `artifact:<contentHash>` target is judged against the expected spec of the
shot that produced it, resolved through the export receipt and that publication
revision's snapshot (FP51-FIX-01 part A). It is never judged against the
project's default composition. An artifact whose producer cannot be resolved is
refused with `artifact-producer-unresolved`.

A measurement that could not run (for example the 600-frame decode budget) is
reported as `n/a` with its reason, never as `measurement-artifact-mismatch` and
never with an empty artifact identity (FP51-FIX-01 part B). Container and audio
facts that were measured are kept.

## Parameters

| Name        | Type   | Required | Range      | Notes                                                                          |
| ----------- | ------ | -------- | ---------- | ------------------------------------------------------------------------------ |
| `targetRef` | string | yes      | length ≥ 1 | Grammar: `shot:<shotId>` \| `project:<projectId>` \| `artifact:<contentHash>`. |

```handbook-tool
{
  "name": "validate",
  "group": "gate-render",
  "purpose": "Run the deterministic verifier against a target reference and return check-registry entries with raw confidence.",
  "params": [
    { "name": "targetRef", "type": "string", "required": true, "minLength": 1 }
  ]
}
```

## Result shape

The tool returns a `DeliveryGateRun`: `{ verdict, blockedBy, results[], entries[] }`.
Two arrays, one truth (FP51-FIX-02):

- **`entries`** is the complete, authoritative list: one AI-14 check entry per check id,
  `{ id, layer-tag, measurement, gate, confidence, evidence-ref }`, after the container
  probe, the caption gate and the measurement producers are merged (D1–D13, the
  caption checks, M and P checks where they were produced). When the probe and a
  measurement both report a check id, a measured failure wins over `check`, then
  `clean`; `n/a` loses to any measured entry.
- **`results`** holds the 13 D-check rows (D1–D13). For every check id it shares with
  `entries` it shows the same `confidence` and the same entry. Its `diagnostic` is the
  winning entry's own reason note, and a row's `verdict` follows the check's delivery
  gate: only a `suspect` on a fail-closed check is `fail`, `n/a` is `not-applicable`,
  everything else is `pass`. Rows never invent an `errorClass` for a measured failure.
  The caption, M and P checks appear only in `entries`.
- **`verdict` and `blockedBy`** are judged after all measurements are merged: a
  fail-closed check (D1–D9, and D10/D11 with a profile) that a measurement reports as a
  failure blocks, even when the container probe could not measure it. Advisory checks
  (D12, D13, M9, P5 and the other M and P checks, D10/D11 without a profile) and `n/a`
  results never change `verdict` or `blockedBy`.

`confidence` is one of `clean | check | suspect | n/a`; `gate` is `fail-closed |
advisory | none`; `layer-tag` is `delivery-container | motion | perceptual |
semantic`. `clean` never means approved, and an unmeasured (`n/a`) or `suspect` check is
never shown as `clean` in either array.

## Limits and quotas

- Measurement comes from the kinocut artifact probe (the FP05 exact probe); a
  probe that cannot run fails closed and produces no facts.
- D1–D9 (and D10/D11 with a profile) are the fail-closed delivery checks; the
  rest are advisory.

## Common errors and corrective action

| Code                           | Corrective action                                        |
| ------------------------------ | -------------------------------------------------------- |
| `invalid-target-ref`           | Use the documented `targetRef` grammar.                  |
| `facade-target-not-found`      | The referenced shot/project must exist in the session.   |
| `artifact-producer-unresolved` | An `artifact:` target is judged against the shot that produced it, resolved through the export receipt. If its single producing shot/publication revision cannot be resolved (`no-receipt`, `no-producing-shot`, `multiple-producing-shots`, `revision-missing`, `foreign-project`, `shot-not-in-revision`, `conflicting-specs`), validate refuses with this code and never falls back to the default composition. Validate `shot:<id>` or re-export the shot. |
| `PROBE_UNAVAILABLE`            | Point `KINOCUT_BIN` at an existing supported binary.     |
| `PROBE_FAILED`                 | Inspect the artifact; retry the probe.                   |
| `PROBE_FRAME_COUNT_UNMEASURED` | Use the supported exact-probe build; do not approximate. |
| `KINOCUT_BUILD_UNSUPPORTED`    | Install the supported (1.16.1 + `--exact`) build.        |
| `stale-revision`               | Re-read the head and retry.                              |

## Example

```json
{ "name": "validate", "arguments": { "targetRef": "shot:proj:shot-1" } }
```
