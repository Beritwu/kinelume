// FP18-mcp-app-workbench-ui — the Workbench panel fragment renderer.
//
// Authority: docs/construction/VM-FACTORY-001/FP18-mcp-app-workbench-ui.md §6 (render
// a projection of Core status, shots, evidence and findings) and §8 (I-6: complete CSP,
// escaped dynamic fields, no external network references).
//
// Pure: it produces an HTML string fragment and performs no I/O. Every dynamic field is
// escaped before interpolation via the View's `escape.ts`; no field can introduce a
// `<script>`, an `<iframe>` or an external element source (`I-6`). This fragment is
// hand-built markup with NO scripting and NO second connection: it only DISPLAYS the
// read-only projection the server handed in.

import { escapeAttribute, escapeHtml } from "../view/escape.js";
import type { WorkbenchProjection } from "./projection.js";

/** Render the status panel. */
function renderStatus(projection: WorkbenchProjection): string {
  const s = projection.status;
  return [
    `<section class="motion-workbench-panel" data-workbench-panel="status">`,
    `<h2>Status</h2>`,
    `<dl>`,
    `<dt>project</dt><dd>${escapeHtml(s.projectId)}</dd>`,
    `<dt>head revision</dt><dd>${escapeHtml(s.headRevisionId)}</dd>`,
    `<dt>revisions</dt><dd>${escapeHtml(s.revisionCount)}</dd>`,
    `<dt>shots</dt><dd>${escapeHtml(s.shotCount)}</dd>`,
    `<dt>tools</dt><dd>${escapeHtml(s.toolCount)}</dd>`,
    `</dl>`,
    `</section>`,
  ].join("");
}

/** Render the read-only shot list. */
function renderShots(projection: WorkbenchProjection): string {
  if (projection.shots.length === 0) {
    return `<section class="motion-workbench-panel" data-workbench-panel="shots"><h2>Shots</h2><p>No shots.</p></section>`;
  }
  const items = projection.shots
    .map(
      (shot) =>
        `<li data-shot-id="${escapeAttribute(shot.id)}" data-duration-frames="${escapeAttribute(
          shot.durationFrames,
        )}"><span class="motion-workbench-shot-label">${escapeHtml(shot.label)}</span>` +
        `<span class="motion-workbench-shot-span">${escapeHtml(shot.order)} / ${escapeHtml(
          shot.durationFrames,
        )}f</span></li>`,
    )
    .join("");
  return `<section class="motion-workbench-panel" data-workbench-panel="shots"><h2>Shots</h2><ol class="motion-workbench-shots">${items}</ol></section>`;
}

/** Render the read-only evidence list. */
function renderEvidence(projection: WorkbenchProjection): string {
  if (projection.evidence.length === 0) {
    return `<section class="motion-workbench-panel" data-workbench-panel="evidence"><h2>Evidence</h2><p>No evidence.</p></section>`;
  }
  const items = projection.evidence
    .map(
      (entry) =>
        `<li data-evidence-ref="${escapeAttribute(entry.ref)}" data-evidence-kind="${escapeAttribute(
          entry.kind,
        )}"><span class="motion-workbench-evidence-ref">${escapeHtml(entry.ref)}</span>` +
        `<span class="motion-workbench-evidence-meta">${escapeHtml(entry.kind)} \u00b7 rev ${
          escapeHtml(entry.revisionId)
        }</span></li>`,
    )
    .join("");
  return `<section class="motion-workbench-panel" data-workbench-panel="evidence"><h2>Evidence</h2><ul class="motion-workbench-evidence">${items}</ul></section>`;
}

/** Render the read-only findings list (Verifier registry, advisory included). */
function renderFindings(projection: WorkbenchProjection): string {
  if (projection.findings.length === 0) {
    return `<section class="motion-workbench-panel" data-workbench-panel="findings"><h2>Findings</h2><p>No findings.</p></section>`;
  }
  const items = projection.findings
    .map(
      (finding) =>
        `<li data-check-id="${escapeAttribute(finding.id)}" data-gate="${escapeAttribute(
          finding.gate,
        )}"><span class="motion-workbench-finding-id">${escapeHtml(finding.id)}</span>` +
        `<span class="motion-workbench-finding-meta">${escapeHtml(finding.layerTag)} \u00b7 ${
          escapeHtml(finding.measurement)
        } \u00b7 ${escapeHtml(finding.gate)} \u00b7 ${escapeHtml(finding.confidence)}</span>` +
        `<span class="motion-workbench-finding-evidence">${escapeHtml(finding.evidenceRef)}</span></li>`,
    )
    .join("");
  return `<section class="motion-workbench-panel" data-workbench-panel="findings"><h2>Findings</h2><ul class="motion-workbench-findings">${items}</ul></section>`;
}

/** Render the preview frame hash (hash only; no raw frame bytes, AI-18). */
function renderPreview(projection: WorkbenchProjection): string {
  const preview = projection.preview;
  if (preview === undefined) {
    return `<section class="motion-workbench-panel" data-workbench-panel="preview"><h2>Preview</h2><p>No preview session.</p></section>`;
  }
  return [
    `<section class="motion-workbench-panel" data-workbench-panel="preview">`,
    `<h2>Preview</h2>`,
    `<dl>`,
    `<dt>session</dt><dd>${escapeHtml(preview.sessionId)}</dd>`,
    `<dt>revision</dt><dd>${escapeHtml(preview.revisionId)}</dd>`,
    `<dt>frames</dt><dd>${escapeHtml(preview.frameCount)}</dd>`,
    `</dl>`,
    `<output class="motion-workbench-frame-hash" data-frame-hash="${escapeAttribute(
      preview.frameContentHash,
    )}">${escapeHtml(preview.frameContentHash)}</output>`,
    `</section>`,
  ].join("");
}

/**
 * Render the whole Workbench projection fragment. It shares the View's one root and
 * one connection; it adds no `<script>` and no `<iframe>`, so `buildViewDocument`
 * keeps the single-runtime guarantee (`AI-03`).
 */
export function renderWorkbenchProjection(projection: WorkbenchProjection): string {
  return [
    renderStatus(projection),
    renderShots(projection),
    renderEvidence(projection),
    renderFindings(projection),
    renderPreview(projection),
  ].join("\n");
}
