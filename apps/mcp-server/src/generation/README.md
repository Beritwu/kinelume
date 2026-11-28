# fal media generation

This optional CLI connects to fal.ai only when an operator chooses a remote action. Local editing, style packs, reference analysis and rendering work without a fal account or API key. The bundled example uses a local queue fixture and incurs no provider charges.

Run these commands from the Video Master checkout against an existing MCP data directory and project ID. The operator CLI uses the same SQLite store and CAS as Scene Studio. The model-visible MCP tool list stays at nine.

## Prepare and approve

Write a local JSON brief containing the fields below. Replace the example unit price, date, quantity and reference with a current price snapshot or provider quote for the chosen settings. Amounts use integer millionths of the currency unit.

```json
{
  "kind": "image",
  "prompt": "A matte ceramic loudspeaker photographed in a daylight studio",
  "model": "fal-ai/flux/schnell",
  "license": "Operator-declared output license",
  "attribution": "Example Studio",
  "priceSource": {
    "kind": "PROVIDER_QUOTE",
    "pricingVersionOrDate": "example",
    "unitPrice": { "currency": "USD", "micros": 1000 },
    "quantity": 1,
    "sourceReference": "example quote"
  }
}
```

```sh
pnpm generate:media prepare ./data project-1 product-still < brief.json
pnpm exec node --experimental-transform-types --import ./e2e/repair-path/register-ts-loader.mjs ./packages/core/src/cost/cli/main.ts budget set --db ./data/motion-mcp.sqlite --project project-1 --currency USD --amount-micros 10000
pnpm exec node --experimental-transform-types --import ./e2e/repair-path/register-ts-loader.mjs ./packages/core/src/cost/cli/main.ts approve --db ./data/motion-mcp.sqlite --estimate ESTIMATE_ID --currency USD --max-micros 1000
```

PowerShell users can pipe the brief with `Get-Content -Raw brief.json | pnpm generate:media prepare ./data project-1 product-still`. The prepare response includes `estimate_id`. The budget and approval commands are explicit local operator decisions. Keep the fal account key in the host's `FAL_KEY` environment variable.

## Submit and resume

```sh
pnpm generate:media submit ./data project-1 product-still APPROVAL_ID
pnpm generate:media refresh ./data project-1 product-still
pnpm generate:media status ./data project-1 product-still
```

Repeat `refresh` to advance a confirmed queue request. `status` reads the local job offline. A succeeded job returns the admitted `asset_ref`, usable with the existing project media binding and materialization APIs. `receipt_ref` identifies the FP47 submission receipt. `result_ref` on success identifies the generated-media provenance record. FP31 accounts for queue submission against the approved estimate. The provider invoice remains the source of actual charges.

The database claims each project/job ID before submission. A repeated command or a restarted process can inspect the same ID without dispatching another paid POST. An ambiguous submission leaves the job in `unknown`, or `submitting` after an interrupted process. Verify the request in the fal account. Use `recover DATA_DIR PROJECT_ID JOB_ID VERIFIED_FAL_REQUEST_ID` to attach that request to the original job. The command verifies the returned queue ID and records operator recovery in provenance. FP31 unknown reservations retain their existing manual reconciliation rules. A deliberate regeneration uses a new job ID, estimate and approval.

## Models and delivery

| Media | Default                        | Additional registered endpoint     |
| ----- | ------------------------------ | ---------------------------------- |
| Image | `fal-ai/flux/schnell`          | `fal-ai/wan/v2.2-5b/text-to-image` |
| Video | `fal-ai/ltx-2.3/text-to-video` | `fal-ai/wan/v2.2-5b/text-to-video` |

fal lists January 4, 2027 as the planned retirement date for the Wan 2.2 5B endpoints. The image and video defaults use separate maintained model registrations. The optional `seed` field accepts non-negative 32-bit integers for models supporting that input.

The adapter submits to a fixed HTTPS queue endpoint, derives the status and result paths from the registered app and the returned request ID, and downloads output from fal CDN hosts or the falserverless GCS bucket. Credentials accompany queue requests only. The bounded download is header-checked and ingested through the existing project-store media admission path. Projects receive separate asset declarations and provenance for identical content while the CAS deduplicates bytes.

The automated queue fixtures exercise all four adapters, SQL restart, duplicate submit, an ambiguous POST, operator recovery, the FP31 budget gate, FP47 receipts and CAS admission of a PNG and a decodable MP4. This verification uses injected transport and incurs no provider charges.

- [Recorded local queue verification](../../../../docs/evidence/openmotion-generation.json)
- [OpenMotion fal BYOK and queue workflow](https://github.com/nexu-io/openmotion/blob/4698dc2c3d601053ed2ed6db66582e01217237e9/skills/openmotion-media/references/providers/fal.md)
- [fal queue protocol](https://fal.ai/docs/documentation/model-apis/inference/queue)
- [FLUX Schnell image API](https://fal.ai/models/fal-ai/flux/schnell/api)
- [LTX 2.3 video API](https://fal.ai/models/fal-ai/ltx-2.3/text-to-video/api)
- [Wan image API](https://fal.ai/models/fal-ai/wan/v2.2-5b/text-to-image/api)
- [Wan video API](https://fal.ai/models/fal-ai/wan/v2.2-5b/text-to-video/api)
