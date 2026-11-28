// M1-02 — the shipped native host document reader, validator and default handle.
//
// The production document is the source module `./host-composition.tsx`. Unlike
// the legacy generated single-file document it resolves its workspace
// dependencies at bundle time through the native esbuild workspace resolver, so
// the reader returns the source bytes only for admission and identity; the
// renderer bundles the real entry point.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { ContentHash } from "@motion/core/renderer-adapter";

import {
  NATIVE_COMPOSITION_KIND,
  NATIVE_COMPOSITION_VERSION,
  type NativeCompositionDocument,
} from "./contracts.js";
import { sha256OfBuffer } from "./hash.js";

/**
 * The fixed host-trusted source token the shipped native document is admitted
 * from. It is a flat host identity, never a path and never a model value.
 */
export const DEFAULT_NATIVE_DOCUMENT_TRUSTED_SOURCE = "host-default-native-document";

/** Absolute path of the shipped native host composition entry module. */
export const NATIVE_HOST_COMPOSITION_PATH = fileURLToPath(
  new URL("./host-composition.tsx", import.meta.url),
);

/** Read the shipped native host document's UTF-8 source bytes. */
export function readDefaultNativeHostDocumentSource(): Uint8Array {
  return new Uint8Array(readFileSync(NATIVE_HOST_COMPOSITION_PATH));
}

/**
 * The structural validator for `(native-chrome-cdp, native-composition, 1)`.
 *
 * Structural only: the bytes must decode as UTF-8, be non-empty, contain no NUL,
 * and export a scene component. It never parses or evaluates the module.
 */
export function validateNativeCompositionDocument(
  bytes: Uint8Array,
  context: { readonly version: string },
): void {
  if (context.version !== NATIVE_COMPOSITION_VERSION) {
    throw new Error(
      `unsupported native-composition document version ${JSON.stringify(context.version)}; ` +
        `this build materializes version ${NATIVE_COMPOSITION_VERSION} only.`,
    );
  }
  if (bytes.byteLength === 0) {
    throw new Error("the native-composition document is empty.");
  }
  if (bytes.includes(0)) {
    throw new Error("the native-composition document contains NUL bytes.");
  }
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("the native-composition document is not valid UTF-8.");
  }
  if (!source.includes("export default") && !source.includes("MotionSceneHost")) {
    throw new Error(
      "the native-composition document does not export a scene component; it is not a version-1 entry module.",
    );
  }
}

/** Options for {@link createDefaultNativeHostDocument}. */
export interface DefaultNativeHostDocumentOptions {
  /** Deterministic input props handed to the scene component. */
  readonly inputProps?: Readonly<Record<string, unknown>>;
}

/**
 * Build the production `NativeCompositionDocument`.
 *
 * `ref` is the canonical `sha256:` of the shipped source bytes, so two calls in
 * one process (and the Project Store admission) agree on identity without
 * sharing an in-memory object.
 */
export function createDefaultNativeHostDocument(
  options: DefaultNativeHostDocumentOptions = {},
): NativeCompositionDocument {
  const source = readDefaultNativeHostDocumentSource();
  const ref = sha256OfBuffer(source) as ContentHash;
  return {
    kind: NATIVE_COMPOSITION_KIND,
    ref,
    entryPoint: resolve(NATIVE_HOST_COMPOSITION_PATH),
    ...(options.inputProps === undefined ? {} : { inputProps: options.inputProps }),
  };
}
