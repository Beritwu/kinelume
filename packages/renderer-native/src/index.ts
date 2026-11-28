// M1-01 Native Chrome CDP Renderer — public `@motion/renderer-native` entry.
//
// A renderer built with zero third-party video-framework dependencies:
//   - `frame-clock-context` — the native React frame clock,
//   - `bundler` — esbuild host-document bundling (write:false, no cache tree),
//   - `cdp-client` — raw Chrome DevTools Protocol over Node's WebSocket,
//   - `native-engine` — concurrent multi-tab PNG capture + hashing,
//   - `native-adapter` — the unified Core `RendererAdapter`.

export {
  DEFAULT_NATIVE_CONCURRENCY,
  DEFAULT_NATIVE_MAX_FRAMES,
  DEFAULT_NATIVE_TIMEOUT_MS,
  NATIVE_COMPOSITION_KIND,
  NATIVE_COMPOSITION_VERSION,
  NATIVE_FRAME_FORMAT,
  NATIVE_RENDERER_ID,
  NATIVE_RENDERER_VERSION,
} from "./contracts.js";
export type {
  NativeCompositionDocument,
  NativeFrameCapture,
  NativeFramesRequest,
  NativeFramesResult,
  NativeRenderEngine,
  NativeRendererId,
  NativeRendererVersion,
  NativeRenderOptions,
  NativeStillRequest,
  NativeStillResult,
  NativeTempCleanupReport,
} from "./contracts.js";

export {
  FrameClockProvider,
  deriveFrameSeed,
  useCurrentFrame,
  useFrameClock,
  useSeededRandom,
  useVideoConfig,
} from "./frame-clock-context.js";
export type {
  FrameClockProviderProps,
  FrameClockSeed,
  FrameClockValue,
} from "./frame-clock-context.js";

export { bundleNativeHostDocument, NATIVE_REPO_ROOT } from "./bundler.js";
export type { NativeHostDocumentBundle, NativeHostDocumentOptions } from "./bundler.js";

export {
  DEFAULT_CDP_COMMAND_TIMEOUT_MS,
  DEFAULT_CHROME_CANDIDATES,
  DEFAULT_CHROME_LAUNCH_TIMEOUT_MS,
  NATIVE_CHROME_ARGS,
  NATIVE_CHROME_SOFTWARE_GPU_ARG,
  launchCdpBrowser,
  resolveChromeBinary,
} from "./cdp-client.js";
export type { CdpBrowser, CdpLaunchOptions, CdpPage } from "./cdp-client.js";

export {
  DEFAULT_MIN_FREE_BYTES,
  createNativeCdpRenderEngine,
  nativeFrameFileName,
} from "./native-engine.js";
export type { NativeCdpRenderEngineOptions } from "./native-engine.js";

export {
  createNativeRendererAdapter,
  nativeAdapterOutputMeta,
  nativeRangeDirectoryName,
  nativeStillFileName,
  nativeStillOutputPath,
} from "./native-adapter.js";
export type { NativeAdapterOutputMeta, NativeRendererAdapterOptions } from "./native-adapter.js";

export { createNativeFrameLocator, nativeRangeOutputDir } from "./frame-locator.js";

export {
  DEFAULT_NATIVE_DOCUMENT_TRUSTED_SOURCE,
  NATIVE_HOST_COMPOSITION_PATH,
  createDefaultNativeHostDocument,
  readDefaultNativeHostDocumentSource,
  validateNativeCompositionDocument,
} from "./host-document.js";
export type { DefaultNativeHostDocumentOptions } from "./host-document.js";

export {
  NATIVE_CAPABILITY_EFFECTS_PROP,
  NATIVE_MODULE_CAPABILITY_IDS,
  NATIVE_WIRED_CAPABILITY_IDS,
  createNativeCapabilityEffectModule,
} from "./host/effect-module.js";
export type { NativeCapabilityEffectModuleOptions } from "./host/effect-module.js";

export {
  NATIVE_TEMP_PREFIX,
  checkDiskHeadroom,
  removeTempDir,
  sweepStaleRenderTempDirs,
  withTempRenderDir,
} from "./temp-cleanup.js";
export type { SweepStaleTempOptions, WithTempRenderDirOptions } from "./temp-cleanup.js";

export { PNG_MAGIC, hasPngMagic, readPngDimensions } from "./png.js";
export type { PngDimensions } from "./png.js";

export { sha256OfBuffer, sha256OfFile } from "./hash.js";

export {
  DEFAULT_CODE_COMPONENT_FRAMES,
  CodeComponentBundleError,
  CodeComponentGateError,
  verifyCodeComponentInChrome,
} from "./code-component-runner.js";
export type {
  CodeComponentVerificationProof,
  VerifyCodeComponentOptions,
} from "./code-component-runner.js";

export { NATIVE_ERROR_CODES, NativeRendererError } from "./errors.js";
export type { NativeErrorCode } from "./errors.js";
