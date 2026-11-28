// M2-01 Headless Render API — public entry.
//
// `@motion/render-api` is a standalone ComfyDeploy-mode HTTP batch render queue:
//   - `createRenderApiServer` — the `node:http` REST surface (auth + 8 routes),
//   - `openRenderQueueStore` — the persistent SQLite queue + CAS byte store,
//   - `createRenderWorkerPool` — the concurrent claim/execute loop,
//   - `createNativeJobExecutor` — the real `@motion/renderer-native` executor,
//   - `createWebhookNotifier` — signed, retrying completion webhooks,
//   - `createHealthProbe` — binary/disk/queue health for `GET /v1/health`.

export * from "./contracts.js";
export {
  ARTIFACT_NAME_PATTERN,
  RENDER_CAS_DIRECTORY,
  RENDER_MANIFEST_ARTIFACT_NAME,
  RENDER_QUEUE_DB_FILE,
  openRenderQueueStore,
} from "./queue-store.js";
export type {
  ClaimedRenderJob,
  CompleteJobInput,
  CreateBatchInput,
  CreateBatchResult,
  ListJobsFilter,
  OpenRenderQueueStoreOptions,
  ReadArtifactResult,
  RenderQueueStore,
} from "./queue-store.js";
export {
  RENDER_API_TEMP_PREFIX,
  blenderRendererReceipt,
  createBlenderJobExecutor,
  createNativeJobExecutor,
  createRenderWorkerPool,
  nativeRendererReceipt,
} from "./worker-pool.js";
export type {
  BlenderJobExecutorOptions,
  ExecuteJob,
  JobExecutionContext,
  JobExecutionOutput,
  NativeJobExecutorOptions,
  RenderWorkerPool,
  RenderWorkerPoolOptions,
} from "./worker-pool.js";
export {
  WEBHOOK_EVENT_HEADER,
  WEBHOOK_EVENTS,
  WEBHOOK_JOB_ID_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
  createWebhookNotifier,
  signWebhookPayload,
  webhookEventFor,
} from "./webhook.js";
export type {
  WebhookEvent,
  WebhookNotifier,
  WebhookNotifierOptions,
  WebhookPayload,
} from "./webhook.js";
export { DEFAULT_MIN_FREE_BYTES, RENDER_API_VERSION, createHealthProbe } from "./health.js";
export type { HealthProbe, HealthProbeOptions } from "./health.js";
export {
  DEFAULT_MAX_BODY_BYTES,
  DEFAULT_RENDER_API_HOST,
  createRenderApiServer,
  isLoopbackHost,
  timingSafeEqualString,
} from "./server.js";
export type { RenderApiServer, RenderApiServerOptions } from "./server.js";
export { PNG_MAGIC, hasPngMagic, readPngDimensions } from "./png.js";
export type { PngDimensions } from "./png.js";
export {
  DEFAULT_ENCODE_TIMEOUT_MS,
  DEFAULT_FRAME_PATTERN,
  DEFAULT_VERIFY_TIMEOUT_MS,
  FFMPEG_BIN_ENV,
  FFPROBE_BIN_ENV,
  SVGVIDEO_TOOLCHAIN_BIN_DIR,
  assertAudioInputFiles,
  encodeAndVerifyMp4,
  resolveFfmpegBinary,
  resolveFfprobeBinary,
} from "./video-export.js";
export type {
  EncodeAndVerifyMp4Options,
  Mp4FfprobeSummary,
  Mp4Verification,
} from "./video-export.js";
