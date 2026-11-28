// N08-04-mcp-app-ui-view — the five Round 2 MVP panels of the single UI View.
//
// Authority: docs/research/motion-mcp-arch-review/16-ui-project-state-boundary.md
//   §3 (Round 2 MVP UI 5 项状态归属表): only the Render-export TRIGGER requires a
//   Core Command; Preview/Errors/Shot list/Current frame are U-layer interactions
//   or P-layer read-only projections. The panels share the ONE U-layer state tree
//   (N08-03) and render from a read-only `structuredContent` projection; no panel
//   is an independent nested app (`AI-03`/§4.2).
//
// Every dynamic field (shot label, Verifier error message, session handle) is
// HTML-escaped before interpolation, and every image/output reference is passed
// through `sanitizeResourceReference` so an external URL can never reach a `src`
// attribute (`I-6`). This module is pure: it produces an HTML string fragment and
// performs no I/O and names no Renderer.

import { escapeAttribute, escapeHtml, sanitizeResourceReference } from "./escape.js";
import type { UiState } from "../state/u-state.js";

/** The five MVP panel ids, in display order. */
export const PANEL_IDS = [
  "preview",
  "errors",
  "shot-list",
  "current-frame",
  "render-export",
] as const;

/** One member of {@link PANEL_IDS}. */
export type PanelId = (typeof PANEL_IDS)[number];

/**
 * How a panel relates to the Core Command path:
 *  - `none`               — pure U-layer interaction (no Core Command);
 *  - `readonly-projection`— displays P-layer data, originates no write;
 *  - `trigger`            — its trigger action is the one P-layer (Core Command) path.
 */
export type PanelCoreCommandRole = "none" | "readonly-projection" | "trigger";

/** A panel's identity and its frozen state attribution (`16` §3). */
export interface PanelDescriptor {
  readonly id: PanelId;
  readonly title: string;
  readonly coreCommandRole: PanelCoreCommandRole;
  /** True only for the Render-export trigger (`16` §3 row ⑤). */
  readonly needsCoreCommand: boolean;
  /** The `16` §3 attribution, verbatim, for auditability. */
  readonly stateAttribution: string;
}

/** The frozen five-panel descriptor table (`16` §3). */
export const PANEL_DESCRIPTORS: readonly PanelDescriptor[] = [
  {
    id: "preview",
    title: "Preview",
    coreCommandRole: "none",
    needsCoreCommand: false,
    stateAttribution: "play/seek/loop = U; frame data = P readonly projection",
  },
  {
    id: "errors",
    title: "Errors",
    coreCommandRole: "readonly-projection",
    needsCoreCommand: false,
    stateAttribution: "readonly projection (structuredContent.compileError)",
  },
  {
    id: "shot-list",
    title: "Shots",
    coreCommandRole: "readonly-projection",
    needsCoreCommand: false,
    stateAttribution: "select = U; list data = P readonly projection",
  },
  {
    id: "current-frame",
    title: "Current frame",
    coreCommandRole: "none",
    needsCoreCommand: false,
    stateAttribution: "U",
  },
  {
    id: "render-export",
    title: "Render / Export",
    coreCommandRole: "trigger",
    needsCoreCommand: true,
    stateAttribution: "trigger = P (Core Command); status display = U readonly projection",
  },
];

/** A read-only shot projection (P layer, `structuredContent`). */
export interface ShotProjection {
  readonly id: string;
  /** UI display label. Untrusted: escaped before rendering. */
  readonly label: string;
  readonly order: number;
  readonly durationFrames: number;
  /** Same-origin / `sha256:` thumbnail reference; external refs are blocked. */
  readonly thumbnailRef?: string;
}

/** A read-only Verifier diagnostic projection (`N06` registry output). */
export interface VerifierErrorProjection {
  readonly checkId: string;
  /** Untrusted: escaped before rendering. */
  readonly message: string;
  readonly layer?: string;
}

/** A read-only preview-session projection (`N05-06`). */
export interface PreviewProjection {
  readonly sessionHandle: string;
  readonly frame: number;
  readonly imageRef?: string;
}

/** A read-only export-status projection (`N05-05`). */
export interface ExportStatusProjection {
  readonly state: string;
  readonly outputRef?: string;
}

/** The complete read-only projection the View renders from. Never Project truth. */
export interface ViewProjection {
  readonly shots: readonly ShotProjection[];
  readonly errors: readonly VerifierErrorProjection[];
  readonly preview?: PreviewProjection;
  readonly exportStatus?: ExportStatusProjection;
}

/** An empty projection (fresh mount; the View re-fetches from the Gateway). */
export const EMPTY_VIEW_PROJECTION: ViewProjection = { shots: [], errors: [] };

/** The shared render context: the ONE U-layer state plus the read-only projection. */
export interface PanelRenderContext {
  readonly uiState: UiState;
  readonly projection: ViewProjection;
}

function renderImage(reference: string | undefined, alt: string): string {
  const sanitized = sanitizeResourceReference(reference);
  if (!sanitized.allowed || sanitized.value === null) {
    return `<span class="motion-view-image-blocked" data-blocked-reason="${escapeAttribute(
      sanitized.reason,
    )}">image unavailable</span>`;
  }
  return `<img class="motion-view-image" src="${escapeAttribute(
    sanitized.value,
  )}" alt="${escapeAttribute(alt)}" />`;
}

function renderPreview(context: PanelRenderContext): string {
  const preview = context.projection.preview;
  if (preview === undefined) {
    return "<p>No preview session.</p>";
  }
  const { playback } = context.uiState;
  return [
    `<div class="motion-view-preview-frame">`,
    renderImage(preview.imageRef, `preview frame ${playback.frame}`),
    `</div>`,
    `<dl>`,
    `<dt>session</dt><dd>${escapeHtml(preview.sessionHandle)}</dd>`,
    `<dt>frame</dt><dd>${escapeHtml(playback.frame)}</dd>`,
    `<dt>playing</dt><dd>${escapeHtml(playback.playing)}</dd>`,
    `<dt>loop</dt><dd>${escapeHtml(playback.loop)}</dd>`,
    `</dl>`,
  ].join("");
}

function renderErrors(context: PanelRenderContext): string {
  const { errors } = context.projection;
  if (errors.length === 0) {
    return "<p>No diagnostics.</p>";
  }
  const items = errors
    .map((error) => {
      const layer =
        error.layer === undefined ? "" : `<span class="layer">[${escapeHtml(error.layer)}]</span> `;
      return `<li data-check-id="${escapeAttribute(error.checkId)}">${layer}${escapeHtml(error.message)}</li>`;
    })
    .join("");
  return `<ul class="motion-view-errors">${items}</ul>`;
}

function renderShotList(context: PanelRenderContext): string {
  const { shots } = context.projection;
  if (shots.length === 0) {
    return "<p>No shots.</p>";
  }
  const selected = context.uiState.selectedShotId;
  const items = shots
    .map((shot) => {
      const isSelected = shot.id === selected;
      return [
        `<li data-shot-id="${escapeAttribute(shot.id)}" aria-selected="${isSelected ? "true" : "false"}">`,
        renderImage(shot.thumbnailRef, shot.label),
        `<span class="motion-view-shot-label">${escapeHtml(shot.label)}</span>`,
        `<span class="motion-view-shot-span">${escapeHtml(shot.order)} / ${escapeHtml(
          shot.durationFrames,
        )}f</span>`,
        `</li>`,
      ].join("");
    })
    .join("");
  return `<ol class="motion-view-shots">${items}</ol>`;
}

function renderCurrentFrame(context: PanelRenderContext): string {
  const { playback } = context.uiState;
  return [
    `<output class="motion-view-current-frame" data-frame="${escapeAttribute(playback.frame)}">`,
    escapeHtml(playback.frame),
    `</output>`,
  ].join("");
}

function renderRenderExport(context: PanelRenderContext): string {
  const status = context.projection.exportStatus;
  const statusHtml =
    status === undefined
      ? "<p>Idle.</p>"
      : [
          `<p class="motion-view-export-state">${escapeHtml(status.state)}</p>`,
          status.outputRef === undefined
            ? ""
            : `<p class="motion-view-export-output">${escapeHtml(status.outputRef)}</p>`,
        ].join("");
  return [
    statusHtml,
    `<button type="button" data-action="render-export-trigger">Render / Export</button>`,
  ].join("");
}

/** Render one panel to an HTML fragment. */
export function renderPanel(panelId: PanelId, context: PanelRenderContext): string {
  let inner: string;
  switch (panelId) {
    case "preview":
      inner = renderPreview(context);
      break;
    case "errors":
      inner = renderErrors(context);
      break;
    case "shot-list":
      inner = renderShotList(context);
      break;
    case "current-frame":
      inner = renderCurrentFrame(context);
      break;
    case "render-export":
      inner = renderRenderExport(context);
      break;
  }
  const descriptor = PANEL_DESCRIPTORS.find((panel) => panel.id === panelId);
  const title = descriptor === undefined ? panelId : descriptor.title;
  return `<section class="motion-view-panel" data-panel="${panelId}"><h2>${escapeHtml(
    title,
  )}</h2>${inner}</section>`;
}

/**
 * Render all five panels into one fragment. They all read the SAME `context`
 * (one shared state tree), so a U-layer change in one panel is immediately
 * visible in the others — there is no per-panel state or nested app.
 */
export function renderViewBody(context: PanelRenderContext): string {
  return PANEL_DESCRIPTORS.map((panel) => renderPanel(panel.id, context)).join("\n");
}
