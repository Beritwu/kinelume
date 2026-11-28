// M1-02 — locked self-contained fonts for deterministic cross-platform
// rendering (Linux / Windows / Colab). Uses `@fontsource/jetbrains-mono` (OFL)
// and `@fontsource/inter` (OFL) inlined by the native esbuild host bundler as
// base64 data URLs, so no network fetch or OS system-font fallback drift can
// occur.
//
// The load is bridged into the native host readiness pass: `__VM_READINESS__()`
// awaits {@link LockedFontLoader}'s hook before a screenshot is captured, which
// is the native equivalent of the framework's delayRender gate.
import { useLayoutEffect } from "react";

// @ts-expect-error — inlined as data URL by the native host bundler (`.woff2` dataurl loader)
import jetbrainsMono400 from "@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2";
// @ts-expect-error — inlined as data URL by the native host bundler (`.woff2` dataurl loader)
import jetbrainsMono700 from "@fontsource/jetbrains-mono/files/jetbrains-mono-latin-700-normal.woff2";
// @ts-expect-error — inlined as data URL by the native host bundler (`.woff2` dataurl loader)
import inter400 from "@fontsource/inter/files/inter-latin-400-normal.woff2";
// @ts-expect-error — inlined as data URL by the native host bundler (`.woff2` dataurl loader)
import inter700 from "@fontsource/inter/files/inter-latin-700-normal.woff2";

import { registerReadinessHook } from "./readiness.js";

export const LOCKED_MONO_FAMILY = "VM JetBrains Mono";
export const LOCKED_SANS_FAMILY = "VM Inter";

interface LockedFontSpec {
  readonly family: string;
  readonly weight: string;
  readonly dataUri: string;
}

const LOCKED_FONTS: readonly LockedFontSpec[] = [
  { family: LOCKED_MONO_FAMILY, weight: "400", dataUri: jetbrainsMono400 as string },
  { family: LOCKED_MONO_FAMILY, weight: "700", dataUri: jetbrainsMono700 as string },
  { family: LOCKED_SANS_FAMILY, weight: "400", dataUri: inter400 as string },
  { family: LOCKED_SANS_FAMILY, weight: "700", dataUri: inter700 as string },
];

let fontsPromise: Promise<void> | null = null;

function decodeDataUriBytes(dataUri: string): ArrayBuffer {
  const comma = dataUri.indexOf(",");
  const base64 = comma >= 0 ? dataUri.slice(comma + 1) : dataUri;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

/** Register the four bundled faces in `document.fonts` exactly once. */
export function ensureLockedFontsLoaded(): Promise<void> {
  if (typeof document === "undefined" || typeof FontFace === "undefined") {
    return Promise.resolve();
  }
  if (fontsPromise !== null) {
    return fontsPromise;
  }
  fontsPromise = (async () => {
    for (const spec of LOCKED_FONTS) {
      const face = new FontFace(spec.family, decodeDataUriBytes(spec.dataUri), {
        weight: spec.weight,
        style: "normal",
      });
      const loaded = await face.load();
      document.fonts.add(loaded);
    }
    await document.fonts.ready;
  })();
  return fontsPromise;
}

/**
 * Mount once inside the native host scene. Holds the host readiness pass until
 * the bundled `VM JetBrains Mono` and `VM Inter` faces are registered.
 */
export function LockedFontLoader(): null {
  useLayoutEffect(() => {
    // Start the load immediately; the readiness hook is what the capture path
    // awaits, so a slow face never produces a fallback-font screenshot.
    void ensureLockedFontsLoaded();
    return registerReadinessHook(() => ensureLockedFontsLoaded(), "locked-fonts");
  }, []);
  return null;
}
