// M1-02 — project-admitted brand layer (font + logo) for the native host.
//
// Only the composition root supplies these project-admitted, licensed CAS
// bytes. The native layer mirrors the shipped production behaviour: a brand
// font is loaded into `document.fonts` and a brand logo is placed by hash. Both
// are readiness-gated through the native host hook bridge.
import { createElement, useLayoutEffect } from "react";

import { Img } from "./primitives.js";
import { registerReadinessHook } from "./readiness.js";

/** Only the composition root supplies these project-admitted, licensed CAS bytes. */
export interface BrandAssetEntry {
  readonly hash: string;
  readonly reviewed: true;
  readonly dataUri: string;
}

const LOGO = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/i;
const FONT = /^data:font\/(?:woff2?|ttf|otf);base64,[A-Za-z0-9+/]+={0,2}$/i;

function requireAsset(
  entries: readonly BrandAssetEntry[],
  hash: unknown,
  mime: RegExp,
): BrandAssetEntry {
  const entry = entries.find((item) => item.hash === hash);
  if (
    typeof hash !== "string" ||
    !/^sha256:[0-9a-f]{64}$/.test(hash) ||
    !entry ||
    entry.reviewed !== true ||
    !mime.test(entry.dataUri)
  ) {
    throw new Error("Missing or invalid project-admitted brand asset: " + String(hash));
  }
  return entry;
}

/** One shared load per data-URI hash, so a re-render never double-registers a face. */
const fontLoads = new Map<string, Promise<void>>();

function loadBrandFont(entry: BrandAssetEntry): Promise<void> {
  const existing = fontLoads.get(entry.hash);
  if (existing !== undefined) return existing;
  const promise = (async () => {
    const binary = atob(entry.dataUri.slice(entry.dataUri.indexOf(",") + 1));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    const loaded = await new FontFace("vm-brand-" + entry.hash.slice(7), bytes.buffer).load();
    document.fonts.add(loaded);
    await document.fonts.ready;
  })();
  fontLoads.set(entry.hash, promise);
  promise.catch(() => {
    if (fontLoads.get(entry.hash) === promise) fontLoads.delete(entry.hash);
  });
  return promise;
}

function BrandFont({ entry }: { entry: BrandAssetEntry }): null {
  useLayoutEffect(() => {
    void loadBrandFont(entry).catch(() => undefined);
    return registerReadinessHook(() => loadBrandFont(entry), "brand-font-" + entry.hash.slice(7));
  }, [entry.hash, entry.dataUri]);
  return null;
}

export function brandDecoration(
  params: Readonly<Record<string, unknown>>,
  entries: readonly BrandAssetEntry[],
) {
  const children = [];
  if (params["fontAssetHash"] !== undefined) {
    const entry = requireAsset(entries, params["fontAssetHash"], FONT);
    children.push(createElement(BrandFont, { key: entry.hash, entry }));
  }
  if (params["logoAssetHash"] !== undefined) {
    const entry = requireAsset(entries, params["logoAssetHash"], LOGO);
    children.push(
      createElement(Img, {
        key: entry.hash,
        src: entry.dataUri,
        alt: "",
        style: {
          position: "absolute",
          right: "2%",
          top: "50%",
          transform: "translateY(-50%)",
          width: "16%",
          maxWidth: 112,
          height: "60%",
          maxHeight: 72,
          objectFit: "contain",
        },
      }),
    );
  }
  return children;
}
