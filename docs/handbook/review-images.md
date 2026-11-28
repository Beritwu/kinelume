# Review images (DERIVED only)

> Loaded on demand. Part of the [Master Handbook](./README.md). Source of truth:
> `apps/mcp-server/src/server/review-image.ts` (`REVIEW_IMAGE_LIMITS`,
> `REVIEW_IMAGE_MIME_TYPES`). Measured-limits evidence:
> `docs/construction/VM-FACTORY-001/FP15-image-limits.md`.

A review image is a bounded **DERIVED** image (a contact sheet, strip or crop)
returned to the model so it can look at what it produced. Raw and hot frames
never cross the JSON/MCP boundary (AI-18). Every delivered image is bound to its
observation, revision, frame index and content hash.

The authoritative caps are the measured-derived values in the single constant
table below.

```handbook-review-image-limits
{
  "mimeTypes": ["image/png", "image/jpeg", "image/webp"],
  "maxImagesPerCall": 300,
  "maxImageBytes": 16777216,
  "maxTotalBytes": 33554432,
  "maxDimensionPx": 4096,
  "minQuality": 1,
  "maxQuality": 95,
  "maxStdioFrameBytes": 67108864
}
```

| Cap                   | Value          | Meaning                                                        |
| --------------------- | -------------- | -------------------------------------------------------------- |
| Images per call       | 300            | count ceiling for one delivery request                         |
| Per-image bytes       | 16 MiB         | one image's byte ceiling                                       |
| Whole-call bytes      | 32 MiB         | total byte ceiling across the delivered images                 |
| Longest side          | 4096 px        | width and height ceiling per image                             |
| Quality range         | 1 … 95         | local recompression range (the model exposes no quality knob)  |
| Host stdio frame      | 64 MiB         | ceiling on one serialized JSON-RPC frame                       |

MIME allowlist: **`image/png`, `image/jpeg`, `image/webp`**, detected by magic
bytes (a declared MIME that disagrees with the bytes is refused). Encoding is
base64 in an `image` content block, never base64 smuggled into a text block.

## When they arrive

Review images are produced from an artifact **only after a successful `render`
in `export` mode** (a preview carries no receipt and is never reference-eligible,
so no preview frame is ever admitted). The `render` export tool result is then:

1. the unchanged outcome text block (the export receipt included),
2. the FP15 metadata text block (`{ images, degraded }`, every image bound to
   `observationId`, `revisionId`, `frameIndex`, `mime`, `evidenceRef` and
   `sha256`),
3. one `image` content block per delivered image.

The delivered kinds are the C-MM DERIVED kinds **contact sheet, strip and crop**
(still, tracked crop and bbox overlay are never sent). A text-only client
(`clientSupportsImages: false`) stops after block 2 with `degraded: true` and no
error.

## Behaviour

- **Bound identity.** An unmodified transport is delivered only when the bytes
  hash to the asserted `sha256` (= the evidence `ref`); a mismatch is refused.
  The image is also checked against the stored evidence's `revisionId` and
  `frameIndex`.
- **Derived copy.** Any downscale/recompress is admitted as a new DERIVED
  identity with a new `sha256` and a recorded `derivedFrom` source hash. A
  derivation that returns the source bytes (no new identity) is refused; a
  derived request with no wired deriver fails closed.
- **No substitutes.** A request that would carry a raw frame, a hot frame, a
  path, a URL or a `resource_link` as image delivery is rejected before any byte
  is read.
- **Fail closed.** An over-limit or unbound request returns a typed error and
  **no image block**. Nothing is truncated and nothing is sent on failure. When
  the failure is the export review-image producer, the published export stays a
  success: the result keeps the outcome text block and adds one typed error block
  instead of images.
- **Text-only degradation.** A client that cannot render image blocks receives
  the metadata as a text block (`degraded: true`) and no error.
- **Preview is text-only.** `render` in `preview` mode returns frame hashes only;
  no preview frame is admitted as review evidence.
- **Mutual exclusion.** A review-image result and `structuredContent` are
  mutually exclusive.

## Errors

See [errors.md §10](./errors.md#10-review-image-transport-derived-only) for the
full `TRANSPORT_*` / `EVIDENCE_*` vocabulary and corrective actions.
