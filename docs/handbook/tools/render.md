# `render`

> Loaded on demand. Part of the [Master Handbook](../README.md). Group:
> gate-render. Source of truth: `apps/mcp-server/src/tools/schemas/render.ts`.

## Purpose

Render a target reference in `preview` or `export` mode. The renderer is decided
deterministically by Core; an optional `renderer` override is accepted only for
the v1 CORE set. In `export` mode this single tool **is** the export stage: it
renders through the composition host and exports the MP4 through kinocut
atomically (there is no separate `export` tool on the frozen surface, AI-13).

## Parameters

| Name        | Type   | Required | Range / domain    | Notes                                                                              |
| ----------- | ------ | -------- | ----------------- | ---------------------------------------------------------------------------------- |
| `targetRef` | string | yes      | length ≥ 1        | `render` requires a `shot:<shotId>` target.                                        |
| `mode`      | string | yes      | `preview, export` | `export` publishes an artifact and a receipt.                                      |
| `renderer`  | string | no       | `remotion`        | Override only for the v1 CORE set; Canvas is a read-only legacy id and is refused. |

```handbook-tool
{
  "name": "render",
  "group": "gate-render",
  "purpose": "Render a shot in preview or export mode; the renderer is decided by Core with an optional v1 CORE override.",
  "params": [
    { "name": "targetRef", "type": "string", "required": true, "minLength": 1 },
    { "name": "mode", "type": "string", "required": true, "enum": ["preview", "export"] },
    { "name": "renderer", "type": "string", "required": false, "enum": ["remotion"] }
  ]
}
```

## Result shape

- `preview`: a session handle for previewing (FP16 separates preview from
  delivery; a preview is cheap, carries no receipt and is never publishable �?see
  the [workflow chapter](../workflow.md) §3). A preview is text-only: it returns
  frame hashes and **no** review image.
- `export`: on success `{ ok: true, receipt }`; on failure
  `{ ok: false, stage, reason, diagnostics }` where `reason` is an `EXPORT_*`
  code (see [errors §7](../errors.md#7-export-orchestration-render-outcome-reason)).
  A successful receipt carries `declaredDocumentRef` and `executedDocumentRef`;
  they must be equal (P03). A successful export result also carries bounded
  DERIVED review images (contact sheet / strip / crop) after the unchanged
  outcome text block: first the FP15 metadata block, then one `image` content
  block per image (see [review-images.md](../review-images.md)). A review-image
  failure is a typed `TRANSPORT_*` / `EVIDENCE_*` block and leaves the export a
  success.

## Limits and quotas

- The render environment has no network (I-7); kinocut is the sole FFmpeg call
  point (I-13).
- The per-render wall-clock budget is a bounded I-4 ceiling.
- Renderer selection is Core's; the model carries no selection burden.

## Common errors and corrective action

| Code                                                                     | Corrective action                                      |
| ------------------------------------------------------------------------ | ------------------------------------------------------ |
| `invalid-target-ref`                                                     | `render` needs `shot:<shotId>`.                        |
| `EXPORT_EXECUTED_DOCUMENT_MISSING` / `EXPORT_EXECUTED_DOCUMENT_MISMATCH` | Stop: the run is not a valid provenance-backed export. |
| `EXPORT_KINOCUT_FAILED`                                                  | Check the supported kinocut build and the input.       |
| `EXPORT_DECLARED_DOCUMENT_UNREGISTERED`                                  | Re-create the shot so it binds an admitted document.   |
| `renderer-unavailable` / `EXPORT_SELECTION_NO_MATCH`                     | Use the zero-argument production composition.          |
| `stale-revision`                                                         | Re-read the head and retry.                            |

## Example

```json
{ "name": "render", "arguments": { "targetRef": "shot:proj:shot-1", "mode": "export" } }
```
