// Sanctioned Google Flow & Flow Music subscription-backed media provider.
//
// Google Labs Flow (Imagen / Veo) and Flow Music (Lyria / MusicFX) run under
// the user's own Google AI Pro / Ultra membership in their signed-in browser.
// We never scrape cookies, spoof identity, or bypass auth/CAPTCHA gates:
//   1. `prepare` records a $0-extra subscription generation brief + portal URL;
//   2. The user generates the image/video/music in Google Flow / Flow Music;
//   3. `fulfillLocal` (or MCP App Asset Library file picker) ingests the
//      downloaded file bytes into CAS with full `google-flow` provenance.

import type { PriceSourceInput } from "@motion/core/cost";

export const GOOGLE_FLOW_MODELS = {
  "google-flow/imagen": "image",
  "google-flow/veo": "video",
  "google-flow-music/lyria": "audio",
} as const;

export type GoogleFlowModel = keyof typeof GOOGLE_FLOW_MODELS;

export const GOOGLE_FLOW_PORTAL_URLS: Readonly<Record<GoogleFlowModel, string>> = Object.freeze({
  "google-flow/imagen": "https://labs.google/fx/tools/flow",
  "google-flow/veo": "https://labs.google/fx/tools/flow",
  "google-flow-music/lyria": "https://labs.google/fx/tools/music-fx",
});

export function isGoogleFlowModel(model: string): model is GoogleFlowModel {
  return Object.hasOwn(GOOGLE_FLOW_MODELS, model);
}

export function googleFlowProviderFor(model: GoogleFlowModel): string {
  return model.startsWith("google-flow-music/") ? "google-flow-music" : "google-flow";
}

export function googleFlowPortalUrl(model: GoogleFlowModel): string {
  return GOOGLE_FLOW_PORTAL_URLS[model];
}

/** Zero-marginal-cost price source for Google membership-covered Flow / Flow Music runs. */
export const GOOGLE_FLOW_SUBSCRIPTION_PRICE_SOURCE: PriceSourceInput = Object.freeze({
  providerId: "google-flow",
  modelId: "google-flow/imagen",
  unitCostUsd: 0,
  unit: "request",
  currency: "USD",
  source: "google-ai-membership",
  effectiveAt: "2026-01-01T00:00:00.000Z",
} as unknown as PriceSourceInput);
