# Error codes and corrective actions

> Loaded on demand. Part of the [Master Handbook](./README.md).
>
> Every code a frozen tool can return appears below. A tool call failure is
> returned as `{ isError: true, tool, code, message }` (`apps/mcp-server/src/gateway/errors.ts`,
> `toToolCallFailure`); `render` additionally returns a non-throwing
> `{ ok: false, stage, reason, diagnostics }` envelope whose `reason` is one of
> the `EXPORT_*` orchestration codes. `code` is the machine-readable discriminant;
> read it, never scrape the message text. The review-image transport (§10) and the
> content-component parameter validator (§11) return their own typed codes on the
> result/render path; they are listed here too.

The authoritative machine-readable list this page is checked against:

```handbook-error-codes
[
  "unknown-tool",
  "invalid-arguments",
  "unauthenticated",
  "anonymous-identity",
  "project-not-found",
  "stale-revision",
  "unknown-error",
  "invalid-target-ref",
  "unsupported-input",
  "facade-target-not-found",
  "artifact-producer-unresolved",
  "capability-family-unavailable",
  "renderer-unavailable",
  "capability-rejected",
  "validation_failed",
  "project_not_found",
  "shot_not_found",
  "revision_not_found",
  "not-found",
  "hash-mismatch",
  "wrong-project",
  "wrong-kind-or-version",
  "unregistered-kind",
  "unsafe",
  "legacy-document",
  "membership-not-from-admission",
  "materialization-over-quota",
  "materialization-unsafe",
  "adapter-unavailable",
  "adapter-failed",
  "artifact-missing",
  "render-document-refused",
  "INVALID_REQUEST",
  "PATH_REJECTED",
  "KINOCUT_TIMEOUT",
  "KINOCUT_OUTPUT_LIMIT",
  "KINOCUT_FAILED",
  "KINOCUT_MALFORMED_OUTPUT",
  "OUTPUT_UNREADABLE",
  "OUTPUT_EMPTY",
  "OUTPUT_INVALID",
  "KINOCUT_BUILD_UNSUPPORTED",
  "PROBE_UNAVAILABLE",
  "PROBE_FAILED",
  "PROBE_FRAME_COUNT_UNMEASURED",
  "FRAME_INDEX_OUT_OF_RANGE",
  "FRAME_EXTRACTION_FAILED",
  "EVIDENCE_DECODE_FAILED",
  "EVIDENCE_OUTPUT_LIMIT",
  "AUDIO_STREAM_MISSING",
  "AUDIO_INPUT_MISSING",
  "AUDIO_MEASUREMENT_FAILED",
  "IMAGE_SEQUENCE_FPS_UNSUPPORTED",
  "EXPORT_INVALID_OPTIONS",
  "EXPORT_PROJECT_NOT_FOUND",
  "EXPORT_SHOT_NOT_FOUND",
  "EXPORT_SELECTION_NO_MATCH",
  "EXPORT_DECLARED_DOCUMENT_UNREGISTERED",
  "EXPORT_EXECUTED_DOCUMENT_MISSING",
  "EXPORT_EXECUTED_DOCUMENT_MISMATCH",
  "EXPORT_RENDER_ARTIFACTS_MISSING",
  "EXPORT_RENDER_ARTIFACT_MISSING",
  "EXPORT_RENDER_ARTIFACT_INTEGRITY_MISMATCH",
  "EXPORT_RENDER_STEP_FAILED",
  "EXPORT_KINOCUT_FAILED",
  "EXPORT_UNSUPPORTED_FRAME_RATE",
  "EXPORT_PUBLISH_FAILED",
  "PREVIEW_NOT_DELIVERABLE",
  "EXPORT_PROVENANCE_COMMIT_FAILED",
  "EXPORT_AUDIO_FAILED",
  "EXPORT_AUDIO_STREAM_MISSING",
  "EXPORT_CAPTIONS_FAILED",
  "EXPORT_CAPTIONS_MISSING",
  "EXPORT_CAPTIONS_OUT_OF_RANGE",
  "EXPORT_COMPLETED",
  "TRANSPORT_INVALID_REQUEST",
  "TRANSPORT_COUNT_EXCEEDED",
  "TRANSPORT_BYTES_EXCEEDED",
  "TRANSPORT_TOTAL_BYTES_EXCEEDED",
  "TRANSPORT_FRAME_EXCEEDED",
  "TRANSPORT_MIME_NOT_ALLOWED",
  "TRANSPORT_MIME_MISMATCH",
  "TRANSPORT_DIMENSION_EXCEEDED",
  "TRANSPORT_DIMENSIONS_UNREADABLE",
  "TRANSPORT_QUALITY_OUT_OF_RANGE",
  "TRANSPORT_RAW_FRAME_REJECTED",
  "TRANSPORT_PATH_REJECTED",
  "TRANSPORT_URL_REJECTED",
  "TRANSPORT_RESOURCE_LINK_REJECTED",
  "TRANSPORT_BINDING_MISSING",
  "TRANSPORT_BINDING_MISMATCH",
  "TRANSPORT_HASH_MISMATCH",
  "TRANSPORT_DERIVE_UNAVAILABLE",
  "TRANSPORT_DERIVE_IDENTITY_NOT_NEW",
  "TRANSPORT_DERIVE_ADMISSION_FAILED",
  "TRANSPORT_STRUCTURED_CONTENT_CONFLICT",
  "EVIDENCE_MISSING",
  "EVIDENCE_TAMPERED",
  "EVIDENCE_EXPIRED",
  "EVIDENCE_INELIGIBLE",
  "CONTENT_PARAM_UNKNOWN_COMPONENT",
  "CONTENT_PARAM_MISSING",
  "CONTENT_PARAM_TYPE",
  "CONTENT_PARAM_UNKNOWN_LANGUAGE",
  "CONTENT_PARAM_UNKNOWN_CHART_TYPE",
  "CONTENT_PARAM_UNKNOWN_ENUM",
  "CONTENT_PARAM_TEXT_TOO_LONG",
  "CONTENT_PARAM_TOO_MANY",
  "CONTENT_PARAM_OUT_OF_RANGE",
  "CONTENT_PARAM_PATH",
  "CONTENT_PARAM_SCRIPT",
  "CONTENT_PARAM_UNDECLARED",
  "CONTENT_PARAM_STRUCTURE",
  "LICENSE_MISSING",
  "LICENSE_OK",
  "LICENSE_USE_REVIEW",
  "LICENSE_USE_OK",
  "LICENSE_USE_NA",
  "BINDING_INVALID_INPUT",
  "BINDING_NOT_ADMITTED",
  "BINDING_SHOT_NOT_FOUND",
  "BINDING_INTERVAL_OUT_OF_RANGE",
  "BINDING_DURATION_UNMEASURED",
  "DERIVE_INVALID_REQUEST",
  "DERIVE_INPUT_NOT_CAS_REF",
  "DERIVE_UNKNOWN_RECIPE",
  "DERIVE_PARENT_NOT_ADMITTED",
  "DERIVE_NO_REVISION",
  "DERIVE_RUNNER_UNAVAILABLE",
  "DERIVE_RUNNER_FAILED",
  "DERIVE_OUTPUT_MISSING",
  "EXPORT_LICENSE_GATE_FAILED",
  "TTS_INVALID_REQUEST",
  "TTS_TEXT_EMPTY",
  "TTS_TEXT_TOO_LONG",
  "TTS_TEXT_CONTROL_CHARACTER",
  "TTS_TEXT_SUSPECT_PATTERN",
  "TTS_VOICE_NOT_REGISTERED",
  "TTS_VOICE_INVALID_REGISTRATION",
  "TTS_LANGUAGE_UNSUPPORTED",
  "TTS_SPEED_OUT_OF_RANGE",
  "TTS_RUNNER_UNAVAILABLE",
  "TTS_ENGINE_PINS_UNAVAILABLE",
  "TTS_ENGINE_PIN_MISSING",
  "TTS_ENGINE_PIN_MISMATCH",
  "TTS_ENGINE_PINS_INVALID",
  "TTS_COST_UNAVAILABLE",
  "TTS_RUNNER_FAILED",
  "TTS_OUTPUT_MISSING",
  "TTS_OUTPUT_TOO_LARGE",
  "TTS_WORKSPACE_REQUIRED"
]
```

## 1. Session admission (before any dispatch; every tool)

Source: `apps/mcp-server/src/security/session-binding.ts`, `identity-enforcement.ts`.

| Code                 | Cause                                                                                      | Corrective action                                                                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unauthenticated`    | The session context carries a missing or blank `_meta.projectId` / `_meta.headRevisionId`. | Supply the host-provided `projectId` and the current `headRevisionId`; never send a blank identity.                                                               |
| `anonymous-identity` | The identity is a reserved shared value (`anonymous` / `default` / `shared`).              | Use the real session identity the host configured; there is no shared bucket.                                                                                     |
| `project-not-found`  | No project with that id exists, or it has no head yet.                                     | The project is created by the host/composition root, not by a tool; check `projectId`, or have the host bootstrap the workspace project.                          |
| `stale-revision`     | The claimed `headRevisionId` does not equal the stored head.                               | Re-read the head (it changes after every write) and retry with the current `headRevisionId`. This applies to reads too, including `list_shots` and `find_recipe`. |

## 2. Gateway validation (every tool)

Source: `apps/mcp-server/src/gateway/translate/invoke.ts`, `errors.ts`.

| Code                | Cause                                                                                      | Corrective action                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `unknown-tool`      | The tool name is not one of the 9 frozen tools.                                            | Use exactly a name from the [tool index](./README.md#3-the-nine-frozen-tools). Withheld families do not exist. |
| `invalid-arguments` | The raw arguments fail the frozen JSON Schema; `message` lists the exact JSON-path issues. | Fix each listed path to the type/range the tool page documents.                                                |
| `unknown-error`     | A thrown value carried no structured `code`.                                               | Treat as a defect: capture the `message` and report it; do not retry blindly.                                  |

## 3. Core facade resolution

Source: `packages/core/src/agent-facade/errors.ts`.

| Code                            | Cause                                                                                                                                        | Corrective action                                                                                 |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `invalid-target-ref`            | `render`/`validate` got a `targetRef` that is not `shot:<id>` / `project:<id>` / `artifact:<hash>` (render also refuses non-`shot` targets). | Use the documented `targetRef` grammar. `render` requires a `shot:` target.                       |
| `unsupported-input`             | A field the frozen Runtime cannot honour was supplied (e.g. `camera_move.amount`).                                                           | Remove the field; it is refused rather than silently dropped.                                     |
| `facade-target-not-found`       | The named shot/project is not part of the session project.                                                                                   | Use a shot id that belongs to `projectId`; list shots first with `list_shots`.                    |
| `artifact-producer-unresolved`  | An `artifact:` target's producing shot could not be resolved through its export receipt (`no-receipt`, `no-producing-shot`, `multiple-producing-shots`, `revision-missing`, `foreign-project`, `shot-not-in-revision`, `conflicting-specs`). | Validate the shot (`shot:<id>`) instead, or re-export the shot so its receipt is recorded; `validate` never falls back to the default composition. |
| `capability-family-unavailable` | A B-group tool named a capability family with no registration.                                                                               | Do not call a family whose Runtime is absent; this indicates a projection defect.                 |
| `renderer-unavailable`          | No v1 CORE renderer matched the requirement.                                                                                                 | Ensure the production composition provides the Remotion adapter; do not request another renderer. |
| `capability-rejected`           | The capability invocation was rejected by N03-04; nothing was written.                                                                       | Read the field paths in the message and correct the invocation.                                   |

## 4. Project command API

Source: `packages/core/src/commands/errors.ts`.

| Code                 | Cause                                                                                          | Corrective action                                          |
| -------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `validation_failed`  | A command payload failed its schema or a field rule (e.g. `patch` present with `op:"remove"`). | Correct the fields the message names.                      |
| `project_not_found`  | The command referenced an unknown project.                                                     | Check the session `projectId`.                             |
| `shot_not_found`     | The command referenced an unknown shot.                                                        | Use `list_shots` to obtain a valid `shotId`.               |
| `stale-revision`     | A compare-and-swap write observed a different head.                                            | Re-read the head and retry; a stale write changes nothing. |
| `revision_not_found` | The command referenced an unknown revision.                                                    | Use a revision id that exists in the project.              |

## 5. Renderer-document resolution (fail-closed; no bytes on any code)

Source: `packages/project-store/src/renderer-documents/errors.ts`. These pass
through `render` unchanged as the failure `reason`.

| Code                            | Cause                                                                                  | Corrective action                                                                              |
| ------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `not-found`                     | The document ref names bytes that are not an admitted document, or the bytes are gone. | Re-create the shot so it binds an admitted default document; do not hand-write document bytes. |
| `hash-mismatch`                 | The on-disk bytes no longer hash to the ref they are addressed by.                     | Treat the CAS object as tampered; fail closed and rebuild the workspace.                       |
| `wrong-project`                 | The ref is admitted for a different project.                                           | Use the document admitted for the session project.                                             |
| `wrong-kind-or-version`         | The binding identity disagrees (rendererId, document kind or version).                 | Do not modify `renderer` from a tool; let Core bind the document.                              |
| `unregistered-kind`             | No resolver is registered for the admission's `(rendererId, kind)`.                    | Report as a projection defect; the kind is never executable.                                   |
| `unsafe`                        | A materialization path/size/archive policy violation (I-3/I-4/I-10).                   | Do not supply paths; retry only after the environment is corrected.                            |
| `legacy-document`               | A declaration without admitted bytes (legacy synthetic refs).                          | Re-create the shot under the production admission seam.                                        |
| `membership-not-from-admission` | A membership row exists without a backing admission record.                            | Report as data corruption; do not bypass.                                                      |

## 6. Render-stage failures (inside `render`)

Source: `packages/core/src/export-orchestration/render-step-error.ts`. Carried as
the `reason` when the render step fails after the document resolved.

| Code                         | Cause                                                                   | Corrective action                                                              |
| ---------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `materialization-over-quota` | The resolved bytes exceed the Core materialization byte ceiling (I-4).  | Reduce the document/asset size; do not raise quotas from a tool.               |
| `materialization-unsafe`     | The materialization directory failed the realpath/prefix lock (I-3).    | Environment defect; correct the filesystem, then retry.                        |
| `adapter-unavailable`        | The matched selection exposed no adapter.                               | The production composition must supply the adapter; report as a wiring defect. |
| `adapter-failed`             | The selected adapter's render failed or returned the wrong output form. | Read the diagnostics; fix the shot/document, then retry.                       |
| `artifact-missing`           | The adapter reported a frame with no materialized artifact on disk.     | Report as a defect; do not fabricate frames.                                   |
| `render-document-refused`    | Resolution failed with an error that carried no structured code.        | Treat as fail-closed; capture the message and report.                          |

## 7. Export orchestration (`render` outcome `reason`)

Source: `packages/core/src/export-orchestration/contract.ts`
(`EXPORT_ORCHESTRATION_DIAGNOSTIC_CODES`). `stage` is one of `validate`,
`selection`, `render`, `export`, `publish`, `commit`.

| Code                                        | Cause                                                                 | Corrective action                                                       |
| ------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `EXPORT_INVALID_OPTIONS`                    | The orchestration options were incomplete.                            | Report as a wiring defect.                                              |
| `EXPORT_PROJECT_NOT_FOUND`                  | The project disappeared before export.                                | Check the workspace; re-open the project.                               |
| `EXPORT_SHOT_NOT_FOUND`                     | The shot disappeared before export.                                   | Re-list shots; re-create the shot.                                      |
| `EXPORT_SELECTION_NO_MATCH`                 | No renderer matched the export requirement.                           | Ensure the production composition is the zero-argument root.            |
| `EXPORT_DECLARED_DOCUMENT_UNREGISTERED`     | The declared document is not an admitted document.                    | Re-create the shot so it binds an admitted default document.            |
| `EXPORT_EXECUTED_DOCUMENT_MISSING`          | The render step returned no executed-document evidence (I-13 / FP03). | Report as a defect; a harness-style step is never production proof.     |
| `EXPORT_EXECUTED_DOCUMENT_MISMATCH`         | The executed document ref differs from the declared ref.              | Fail closed; the run is not a valid export.                             |
| `EXPORT_RENDER_ARTIFACTS_MISSING`           | The render step produced no artifacts.                                | Check the shot duration/composition; retry.                             |
| `EXPORT_RENDER_ARTIFACT_MISSING`            | A produced artifact has no file on disk.                              | Report as a defect; do not fabricate frames.                            |
| `EXPORT_RENDER_ARTIFACT_INTEGRITY_MISMATCH` | A produced artifact's bytes no longer match its content hash.         | Fail closed; rebuild the render.                                        |
| `EXPORT_RENDER_STEP_FAILED`                 | The render step threw a structured error (see §5/§6 for its code).    | Read the nested code and act on it.                                     |
| `EXPORT_KINOCUT_FAILED`                     | The kinocut export invocation failed or could not start.              | Check `KINOCUT_BIN` points at the supported (version, `--exact`) build. |
| `EXPORT_UNSUPPORTED_FRAME_RATE`             | The composition fps is not an integer in `[1, 60]` (FP04-FIX-01 v1 image-sequence export). | Set the project composition to an integer rate in range; non-integer/NTSC rates are deferred to v2. Nothing was rendered. |
| `FRAME_INDEX_OUT_OF_RANGE`                  | A requested frame index is outside the artifact's frame count (FP13 evidence).   | Use an index within the probed `frameCount`; render first if longer. |
| `FRAME_EXTRACTION_FAILED`                   | The kinocut frame extraction call failed or timed out (FP13).                    | Check `KINOCUT_BIN`, artifact readability, and the I-4 limits; retry with fewer frames. |
| `EVIDENCE_DECODE_FAILED`                    | A kinocut-extracted frame could not be decoded in-process for measurement (FP13). | The artifact is likely corrupt; re-render, then retry. |
| `EVIDENCE_OUTPUT_LIMIT`                     | The inspection-evidence run exceeded its total output byte ceiling (I-4).        | Reduce the requested frames or artifact size; the run is fail-closed. |
| `EXPORT_PUBLISH_FAILED`                     | Atomic publication of the final artifact failed.                      | Retry after correcting the output directory.                            |
| `PREVIEW_NOT_DELIVERABLE`                   | A preview-classed artifact reached the delivery pipeline (FP16).      | Never publish a preview; run a real export (`render mode="export"`) to produce a delivery. |
| `EXPORT_PROVENANCE_COMMIT_FAILED`           | The receipt/provenance commit failed.                                 | Re-read the head and retry; nothing partial is kept.                    |
| `EXPORT_AUDIO_FAILED`                       | The FP24 audio mix+mux stage failed (no invoker, no tracks, or a kinocut/artifact failure). | Check the audio assets and the mix+mux wiring; nothing partial is kept. |
| `EXPORT_AUDIO_STREAM_MISSING`               | Audio was declared but the delivered artifact carries no audio stream (FP24). | Fail closed; the mix did not produce an audio track. Do not ship. |
| `EXPORT_CAPTIONS_FAILED`                    | The FP25 caption sidecar could not be written or published atomically with the delivery. | Check the caption `casRoot` and the output directory; nothing partial is kept. |
| `EXPORT_CAPTIONS_MISSING`                   | Captions were declared but the track carries no cue, or a cue has empty text (FP25). | Supply a non-empty cue set; declared captions must have something to show. |
| `EXPORT_CAPTIONS_OUT_OF_RANGE`              | A declared cue is invalid: negative/operator frame, end not after start, overlap, or beyond the delivered duration (FP25). | Fix the CaptionTrack cue range; it must lie inside `[0, durationInFrames)`. |
| `EXPORT_LICENSE_GATE_FAILED`                | The FP29 `delivery.license` fail-closed gate refused delivery: a media asset bound to the delivered Shot carries no usable license declaration. | Declare the bound asset's license (or unbind it); nothing is written. See §12 `LICENSE_MISSING`. |
| `EXPORT_COMPLETED`                          | Success marker on the emitted diagnostic.                             | Not an error; the receipt is on `result.receipt`.                       |

## 8. Export/FFmpeg (kinocut) codes

Source: `packages/export-ffmpeg/src/errors.ts` (`EXPORT_ERROR_CODES`). Surfaced
through `render` (§7 `EXPORT_KINOCUT_FAILED` wraps the transport) and through
`validate` (the artifact probe raises them directly).

| Code                           | Cause                                                                      | Corrective action                                        |
| ------------------------------ | -------------------------------------------------------------------------- | -------------------------------------------------------- |
| `INVALID_REQUEST`              | The kinocut request was malformed.                                         | Report as a wiring defect.                               |
| `PATH_REJECTED`                | A path failed the concentrated path policy (I-3).                          | Never supply paths from a tool; correct the environment. |
| `KINOCUT_TIMEOUT`              | The kinocut invocation exceeded its bounded wall-clock (I-4).              | Retry once; if it persists, reduce the shot size.        |
| `KINOCUT_OUTPUT_LIMIT`         | Output exceeded the byte ceiling (I-4).                                    | Reduce duration/resolution.                              |
| `KINOCUT_FAILED`               | kinocut exited non-zero.                                                   | Check the supported build and the input timeline.        |
| `KINOCUT_MALFORMED_OUTPUT`     | kinocut's output could not be parsed.                                      | Check the supported build.                               |
| `OUTPUT_UNREADABLE`            | The produced artifact could not be read.                                   | Retry; correct file permissions.                         |
| `OUTPUT_EMPTY`                 | The produced artifact had zero bytes.                                      | Retry the export.                                        |
| `OUTPUT_INVALID`               | The produced artifact failed container validation.                         | Retry; check the supported build.                        |
| `KINOCUT_BUILD_UNSUPPORTED`    | The observed `--version`/`--exact` capability pair does not match the pin. | Install the supported (1.16.1 + `--exact`) build.        |
| `PROBE_UNAVAILABLE`            | The probe binary could not be started.                                     | Point `KINOCUT_BIN` at an existing supported binary.     |
| `PROBE_FAILED`                 | The probe ran but failed.                                                  | Inspect the artifact; retry the probe.                   |
| `PROBE_FRAME_COUNT_UNMEASURED` | The exact frame count could not be measured.                               | Use the supported exact-probe build; do not approximate. |
| `AUDIO_STREAM_MISSING`         | Audio was declared but the produced artifact carries no audio stream (FP24). | Fail closed; the mix+mux produced no audio track. Do not ship. |
| `AUDIO_INPUT_MISSING`          | A declared audio asset is missing or unreadable (FP24).                    | Re-ingest the audio asset; do not reference a path that is not a known CAS asset. |
| `AUDIO_MEASUREMENT_FAILED`     | A kinocut audio measurement read failed (FP24).                            | Check `KINOCUT_BIN` (the supported build) and the artifact; the audio facts are unavailable. |
| `IMAGE_SEQUENCE_FPS_UNSUPPORTED` | A frame-sequence export was asked for a non-integer or out-of-range fps (FP04-FIX-01 v1). | Use an integer composition fps in `[1, 60]`; the request is refused before kinocut runs. |

## 9. How to read an error and when to stop

- Read `code` (or `render`'s `reason`) first. `message` carries the exact
  JSON-path issues for `invalid-arguments` and the field paths for
  `validation_failed` / `capability-rejected`.
- `stale-revision` is recoverable: re-read the head and retry. Every other
  admission failure is not retried with the same context.
- `EXPORT_EXECUTED_DOCUMENT_MISSING` / `EXPORT_EXECUTED_DOCUMENT_MISMATCH` are
  stop conditions: the run is not a valid, provenance-backed export. Do not try
  to work around them; a harness-style render step is never production proof.
- `unknown-tool` / `unknown-error` / `unregistered-kind` / `adapter-unavailable`
  indicate a projection or wiring defect: stop and report, do not improvise a
  substitute path.

## 10. Review-image transport (DERIVED only)

Source: `apps/mcp-server/src/server/review-image.ts`. A bounded DERIVED review
image delivered on the tool-result path (see
[review-images.md](./review-images.md)) fails **closed** with one of these typed
codes; no image block is sent on failure. `EVIDENCE_*` codes come from the
evidence store; the rest are transport violations.

| Code                                    | Cause                                                                 | Corrective action                                                        |
| --------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `TRANSPORT_INVALID_REQUEST`             | The delivery request was not a well-formed object / image entry.      | Fix the request shape; each image entry is an object with a binding.     |
| `TRANSPORT_COUNT_EXCEEDED`              | More images than the per-call count cap.                              | Send at most 300 images per call.                                        |
| `TRANSPORT_BYTES_EXCEEDED`              | One image is above the per-image byte cap.                            | Reduce the image size (≤ 16 MiB).                                        |
| `TRANSPORT_TOTAL_BYTES_EXCEEDED`        | The images together exceed the whole-call byte cap.                   | Send fewer/smaller images (≤ 32 MiB total).                              |
| `TRANSPORT_FRAME_EXCEEDED`              | The serialized JSON-RPC frame is above the stdio frame cap.           | Send fewer/smaller images (≤ 64 MiB frame).                              |
| `TRANSPORT_MIME_NOT_ALLOWED`            | The bytes are not a png/jpeg/webp payload, or a bad declared MIME.    | Use a png/jpeg/webp image.                                               |
| `TRANSPORT_MIME_MISMATCH`               | Bytes and declared MIME disagree.                                     | Declare the actual image MIME.                                           |
| `TRANSPORT_DIMENSION_EXCEEDED`          | An image side is above the dimension cap.                             | Downscale so both sides are ≤ 4096 px.                                   |
| `TRANSPORT_DIMENSIONS_UNREADABLE`       | The image header exposes no readable dimensions.                      | Use a valid png/jpeg/webp payload.                                       |
| `TRANSPORT_QUALITY_OUT_OF_RANGE`        | A requested quality is outside `[1, 95]`.                             | Use a quality in `[1, 95]` (or omit it).                                 |
| `TRANSPORT_RAW_FRAME_REJECTED`          | A raw/hot frame was sent as image delivery.                           | Never send raw/hot frames; reference admitted evidence.                  |
| `TRANSPORT_PATH_REJECTED`               | A filesystem path was used as image delivery.                         | Reference evidence by content hash, never a path.                        |
| `TRANSPORT_URL_REJECTED`                | A URL was used as image delivery.                                     | No network delivery; reference admitted evidence.                        |
| `TRANSPORT_RESOURCE_LINK_REJECTED`      | A `resource_link` substituted for image bytes.                        | Deliver real derived image bytes.                                        |
| `TRANSPORT_BINDING_MISSING`             | The observation/revision/frame/hash binding is missing or malformed.  | Bind every image to observation, revision, frame index and `sha256`.     |
| `TRANSPORT_BINDING_MISMATCH`            | The stored evidence's revision/frame disagrees with the request.      | Use the evidence that matches the requested revision/frame.              |
| `TRANSPORT_HASH_MISMATCH`               | The stored bytes do not hash to the asserted `sha256`.                | Re-resolve the evidence; the assertion is wrong or the bytes tampered.   |
| `TRANSPORT_DERIVE_UNAVAILABLE`          | A derived copy was requested but no downscale implementation is wired. | Request an unmodified image, or have the host wire the deriver.          |
| `TRANSPORT_DERIVE_IDENTITY_NOT_NEW`     | The "derived" copy returned bytes identical to the source.            | A derived copy must have a new `sha256`; do not pass the source through. |
| `TRANSPORT_DERIVE_ADMISSION_FAILED`     | The derived copy could not be admitted to the evidence store.         | Retry; report a store defect if it persists.                             |
| `TRANSPORT_STRUCTURED_CONTENT_CONFLICT` | A review-image result also set `structuredContent`.                   | Images and `structuredContent` are mutually exclusive.                   |
| `EVIDENCE_MISSING`                      | The referenced evidence does not exist.                               | Reference an admitted evidence entry.                                    |
| `EVIDENCE_TAMPERED`                     | The evidence bytes no longer match their content hash.                | Fail closed; rebuild the evidence.                                       |
| `EVIDENCE_EXPIRED`                      | The evidence entry has expired.                                       | Re-generate the inspection evidence.                                     |
| `EVIDENCE_INELIGIBLE`                   | The evidence is not eligible for review (e.g. raw/non-derived).       | Use a reference-eligible DERIVED evidence entry.                         |

## 11. Content-component parameters (FP37)

Source: `packages/core/src/frame-component/content-components.ts`
(`CONTENT_COMPONENT_ISSUE_CODES`). The component wrappers validate parameters at
the top of `render`, so an illegal parameter set is refused **before any frame**
with one of these issue codes (see
[content-components.md](./content-components.md)). The `path` in each issue
names the exact parameter.

| Code                              | Cause                                                                  | Corrective action                                                       |
| --------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `CONTENT_PARAM_UNKNOWN_COMPONENT` | The component id is not one FP37 registers.                            | Use one of the six `content.*` ids.                                     |
| `CONTENT_PARAM_MISSING`           | A required parameter is absent.                                        | Supply the named required parameter.                                    |
| `CONTENT_PARAM_TYPE`              | A parameter has the wrong scalar type.                                 | Supply the declared type (number/boolean/string/enum/text/…).           |
| `CONTENT_PARAM_UNKNOWN_LANGUAGE`  | A code language id is not in the fixed list.                           | Use a language from the `content.code` fixed list.                      |
| `CONTENT_PARAM_UNKNOWN_CHART_TYPE`| A chart type is not in the fixed list.                                 | Use `bar`, `line` or `pie`.                                             |
| `CONTENT_PARAM_UNKNOWN_ENUM`      | An enum value is not an allowed member.                                | Use a declared enum value.                                              |
| `CONTENT_PARAM_TEXT_TOO_LONG`     | Display text exceeds a length cap.                                     | Shorten the text (≤ 8000, ≤ 2000 per line).                             |
| `CONTENT_PARAM_TOO_MANY`          | A list exceeds its item cap.                                           | Send fewer items (series, entries, nodes, edges, transforms…).          |
| `CONTENT_PARAM_OUT_OF_RANGE`      | A number is outside its closed range.                                  | Use a value inside the declared `[minimum, maximum]`.                   |
| `CONTENT_PARAM_PATH`              | A value names a filesystem path or network URL where CAS is required.  | Use a `sha256:<hex>` CAS address, never a path or URL.                  |
| `CONTENT_PARAM_SCRIPT`            | A value smuggles a script/code string into a token field.              | Supply a declared value, not code.                                      |
| `CONTENT_PARAM_UNDECLARED`        | A parameter is not declared by the component.                          | Remove the unknown field.                                               |
| `CONTENT_PARAM_STRUCTURE`         | A nested structure is malformed (endpoint mismatch, bad span, …).      | Fix the nested value to the declared shape.                             |

## 12. Library/host codes (FP29)

Source: `packages/verifier/src/gates/license-delivery/` (the AI-14 registry
*diagnostics* for `delivery.license` / `delivery.license.use`),
`packages/project-store/src/media/binding.ts` and
`packages/core/src/derivation/` (`deriveAsset`). These are **not** returned by the
9 frozen tools: the license gate, `bindShotMedia` and `deriveAsset` are
library/host functions (ACR-FACTORY-FP29-001 §6 items 1/4-5, §9). The gate
diagnostics are read off the registered check `evidence-ref` note, `BINDING_*`
codes surface as a typed `MediaBindingError`, and `DERIVE_*` codes surface as a
typed `DerivationError`.

| Code                              | Cause                                                                  | Corrective action                                                       |
| --------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `LICENSE_MISSING`                 | `delivery.license` fail-closed: a bound asset has no usable (non-blank, non-`unknown`/`none`/`n/a`) license declaration. | Declare the bound asset's license (a user-owned file needs an explicit declaration such as `own-work`); do not ship. |
| `LICENSE_OK`                      | `delivery.license` pass: every bound asset declares a license.         | Not an error; the declaration is present (it is not proven true).        |
| `LICENSE_USE_REVIEW`              | `delivery.license.use` advisory: a present license's suitability or a missing attribution is flagged. | Advisory only (AI-15); it never blocks. Review the license/attribution manually. |
| `LICENSE_USE_OK`                  | `delivery.license.use` advisory: every bound asset declares a license and an attribution. | Not an error.                                                           |
| `LICENSE_USE_NA`                  | `delivery.license.use` not-applicable: no asset is bound.              | Not an error.                                                           |
| `BINDING_INVALID_INPUT`           | A `bindShotMedia` request is malformed (missing id, non-`sha256:` ref, or a non-integer/negative interval). | Correct the request so it names a `sha256:` admitted asset and a valid frame interval. |
| `BINDING_NOT_ADMITTED`            | The bound ref is not an admitted asset of the same project (unadmitted or cross-project). | Ingest the media into the project first; do not bind another project's asset. |
| `BINDING_SHOT_NOT_FOUND`          | The named shot does not exist in the project.                          | Use a shot id that belongs to `projectId`.                              |
| `BINDING_INTERVAL_OUT_OF_RANGE`   | The frame interval lies beyond the measured media duration.            | Narrow the interval so `startFrame + durationInFrames <= mediaDurationInFrames`. |
| `BINDING_DURATION_UNMEASURED`     | An interval was given but no real measured media duration was supplied. | Measure the media duration (FP05 kinocut probe) before binding an interval. |
| `DERIVE_INVALID_REQUEST`          | A `deriveAsset` request is malformed (missing id/workspace, or a non-object `params`). | Correct the request.                                                    |
| `DERIVE_INPUT_NOT_CAS_REF`        | The derivation input is not a `sha256:` CAS handle (a URL, path or model string). | Pass the content address of an asset already admitted to the project's CAS. |
| `DERIVE_UNKNOWN_RECIPE`           | `recipeId` is not one of the frozen recipes (`video.format.mp4`, `audio.extract.wav`, `video.format.webm`). | Use a frozen recipe id; alpha and font-subset recipes are excluded.      |
| `DERIVE_PARENT_NOT_ADMITTED`      | The parent is not an admitted asset of the same project (missing, legacy, or another project's asset). | Ingest the source into the project first.                               |
| `DERIVE_NO_REVISION`              | The project has no head revision to anchor the AI-12 provenance edge.  | Commit a revision before deriving.                                      |
| `DERIVE_RUNNER_UNAVAILABLE`       | No derivation runner seam was supplied.                                | Supply a `DerivationRunner` (production: `createIsolatedKinocutRunner`, which runs the decoder inside the FP30 gate). |
| `DERIVE_RUNNER_FAILED`            | The decoder refused (non-zero exit) or timed out.                      | Inspect the recipe/decoder stderr; nothing is admitted on failure.       |
| `DERIVE_OUTPUT_MISSING`           | The decoder reported success but produced no output file.              | Fail closed; retry the recipe and check the decoder.                     |

## 13. Library/host codes (FP30 / FP30-FIX-01)

Source: `packages/isolation/src/` (`errors.ts`). The isolation gate is a
library/host function (`assertIsolated`, `createIsolationHost(...).runIsolated`),
**not** one of the 9 frozen tools; these codes surface as a typed
`IsolationError` (ACR-FACTORY-FP30-001; ACR-FACTORY-FP29-002 §6 option A). Every
isolation failure is fail-closed: nothing executes and no output re-enters the
project.

| Code                                 | Cause                                                                  | Corrective action                                                       |
| ------------------------------------ | ---------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `ISOLATION_REQUIRED`                 | A dependent entry point was called without the branded call context, or the sandbox helper could not be launched/enforced. Isolation is default-on and cannot be disabled (I-14). | Call the dependent entry through `runIsolated` and present the returned context; ensure the host-configured helper exists. |
| `SANDBOX_LIMIT`                      | The job exceeded the wall-clock cap, the memory cap, an input/output byte cap, or the output-file count. | Raise the declared limit (I-4) or reduce the job; the process tree was terminated. |
| `SANDBOX_NETWORK_DENIED`             | Reserved for a distinctly observable network denial (Windows/AppContainer reports an ordinary socket failure; containment is the observable proof). | Not actionable on the current host; containment is enforced.             |
| `ISOLATION_RUNTIME_ROOT_INVALID`     | A host-configured decoder `runtimeRoots` entry was rejected: not absolute, missing, not a directory, canonicalizing through a symbolic link/junction, a volume root, a system directory, overlapping the sandbox staging tree, or over the count/size ceiling. | Fix the host's decoder runtime-root configuration; the sandbox fails closed and nothing runs. |
| `ISOLATION_OUTPUT_INVALID`           | A sandbox output failed FP28 ingest (I-3/I-10) or left the output directory. | Fail closed; inspect the decoder.                                        |
| `ISOLATION_JOB_FAILED`               | The sandboxed job exited non-zero and produced no output.               | Inspect the decoder stderr; nothing is admitted.                         |

## 14. Local narration producer (FP34)

Source: `packages/core/src/tts/` (`synthesizeNarration`, errors in
`packages/core/src/tts/errors.ts`). These are **not** returned by the 9 frozen
tools: the local narration operation is a library/host function
(ACR-FACTORY-FP34-002 §6). They surface as a typed `TtsError`. Phase B adds **no
new codes**: the real engine runs inside the FP30 gate, so an isolation failure
surfaces the FP30 codes of §13 (`ISOLATION_REQUIRED`, `SANDBOX_LIMIT`,
`ISOLATION_JOB_FAILED`, `ISOLATION_OUTPUT_INVALID`, `ISOLATION_RUNTIME_ROOT_INVALID`)
as a typed `IsolationError`, and `synthesizeNarration` wraps a runner failure as
`TTS_RUNNER_FAILED` with the isolation error as its cause.

| Code                          | Cause                                                                                     | Corrective action                                                              |
| ----------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `TTS_INVALID_REQUEST`         | The request or its host context is structurally invalid (missing `projectId`/`sessionId`). | Supply a well-formed request and host/session context.                         |
| `TTS_TEXT_EMPTY`              | The narration text is empty.                                                               | Supply non-empty narration script text.                                        |
| `TTS_TEXT_TOO_LONG`           | The narration text exceeds the 2000-character cap.                                         | Shorten the script (≤ 2000 characters).                                        |
| `TTS_TEXT_CONTROL_CHARACTER`  | The text carries a control character.                                                      | Send plain script text (tab/newline/CR only).                                  |
| `TTS_TEXT_SUSPECT_PATTERN`    | The text carries a path/script/markup fragment.                                            | Narration is plain script text only; no paths, code or markup (I-3, I-9).       |
| `TTS_VOICE_NOT_REGISTERED`    | `voiceId` names no registered voice.                                                       | Use a registered voice id (`melo-zh-default` in the first delivery).            |
| `TTS_VOICE_INVALID_REGISTRATION` | A voice entry lacks a licence id or a weights hash.                                     | Fix the registry entry; a voice with unrecorded terms is never selectable.      |
| `TTS_LANGUAGE_UNSUPPORTED`    | `language` is outside the voice's supported set (`zh`).                                     | Use a language the voice supports.                                             |
| `TTS_SPEED_OUT_OF_RANGE`      | `speed` is outside `[0.7, 1.2]` (default 0.85).                                            | Use a speed inside the closed range.                                           |
| `TTS_RUNNER_UNAVAILABLE`      | No engine runner seam was supplied.                                                        | Supply the runner seam (production: `createIsolatedMeloRunner`, the FP30 launcher). |
| `TTS_ENGINE_PINS_UNAVAILABLE` | No engine PINS configuration was supplied.                                                 | Host-configures the PINS.json path and file roots.                             |
| `TTS_ENGINE_PIN_MISSING`      | A pinned engine file is missing on disk.                                                   | Operator places the pinned weights/runtime; nothing runs until then.           |
| `TTS_ENGINE_PIN_MISMATCH`     | A pinned file's sha256 disagrees with PINS.json.                                           | Fail closed (I-10); re-place the exact pinned bytes.                           |
| `TTS_ENGINE_PINS_INVALID`     | PINS.json is unreadable/malformed or a pin key has no host root.                           | Fix the PINS file or the host root mapping.                                     |
| `TTS_COST_UNAVAILABLE`        | No FP31 recorder was supplied; a local run may not bypass FP31.                            | Supply the FP31 cost recorder.                                                  |
| `TTS_RUNNER_FAILED`           | The engine run refused (non-zero exit) or timed out.                                       | Inspect the engine stderr; nothing is admitted on failure.                      |
| `TTS_OUTPUT_MISSING`          | The engine reported success but produced no output file.                                   | Fail closed; check the engine.                                                  |
| `TTS_OUTPUT_TOO_LARGE`        | The engine output exceeds the per-run byte ceiling (I-4).                                  | Reduce the requested duration/text; the run is fail-closed.                     |
| `TTS_WORKSPACE_REQUIRED`      | No scratch workspace directory was supplied or it is unreadable (I-3).                     | Host-supplies an existing scratch directory.                                    |
