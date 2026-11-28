// N08-01 group A — `update_shot` (project/shot lifecycle).
//
// This tool is the single approved merge that resolves the `15` §5.1 17-vs-16
// arithmetic error: the draft listed `update_shot` AND `remove_shot` as two
// tools, but the claimed total was 16. This node folds `remove_shot` into
// `update_shot` via a discriminated `op` field (`patch` default | `remove`),
// so the family yields one tool (node §6, AC3/AC4). No other tool in any group
// is merged or split.
//
// The two-state semantics are type-enforced by `allOf`/`if`/`then`:
//   - op absent or "patch"  -> `patch` is REQUIRED;
//   - op == "remove"        -> `patch` MUST be absent.
//
// `patch` mirrors the N02-06 `UpdateShotPatch` field set. `id`/`projectId` are
// deliberately not accepted (N02-06 rejects them precisely).

import type { ToolDescriptor } from "../contract.js";

export const updateShotTool = {
  name: "update_shot",
  description:
    'Update or remove one shot. Use op="patch" (default) with a patch object to bind visual components (via patch.capability) or change shot fields, or op="remove" to delete the shot. ' +
    'To render code, terminal, charts, diagrams, or characters, set patch.capability to an array of { capabilityId, version: "1", params } objects. ' +
    "Key components (all require width & height, e.g. 1280x720): " +
    '1) content.code: { width, height, source (string), language ("typescript"|"python"|"javascript"|"rust"|"go"|"bash"|...), mode? ("plain"|"typing"|"diff"|"morph"), skin? ("dark-2026"|"apple-terminal-pro"|"swiss-light"), title?, highlight?: [{ startLine, endLine }], steps?: [{ source, durationFrames, highlight? }], callout?: { line, text }, autoFocusZoom?: boolean, typingRate?: number, fontSize?: number }; ' +
    '2) content.terminal: { width, height, entries: [{ command, output, exitCode }], skin? ("apple-terminal-pro"|"dark-2026"), title?, typingRate?, fontSize? }; ' +
    '3) vcg.character.rig: { width, height, rigFamily?: "vm-humanoid-v1", look?: "presenter-slate", action?: "wave"|"point"|"explain", accentColor?, background?, caption? }; ' +
    '4) vcg.vector.scene: { width, height, scene: { viewBoxWidth, viewBoxHeight, background?, backgroundBottom?, nodes: [{ id, kind ("group"|"rect"|"circle"|"ellipse"|"path"|"polygon"|"text"), fill?, stroke?, d?, cx?, cy?, r?, x?, y?, width?, height?, points?, text?, animate?: { tx?, ty?, scale?, rotateDeg?, opacity? }, children? }] }, title?, subtitle? }; ' +
    "5) content.chart / content.architecture / content.image / content.css3d / vcg.type.kinetic / vcg.chart.animated / vcg.ui.showcase.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["shotId"],
    properties: {
      shotId: { type: "string", minLength: 1 },
      op: {
        type: "string",
        enum: ["patch", "remove"],
        default: "patch",
        description: "Default `patch`; `remove` deletes the shot and must not carry a patch.",
      },
      patch: {
        type: "object",
        additionalProperties: false,
        minProperties: 1,
        properties: {
          order: { type: "integer", minimum: 0 },
          time: { type: "object" },
          renderer: { type: "object" },
          capability: {
            type: "array",
            description:
              'Visual/content component invocations mounted on this shot. Each item is { capabilityId, version: "1", params }, e.g. content.code, content.terminal, vcg.character.rig, content.chart, vcg.type.kinetic.',
          },
          escapeHatch: { type: "object" },
          acceptance: { type: "array" },
          provenance: { type: "object" },
          libraryItem: {
            type: "object",
            additionalProperties: false,
            required: ["pin"],
            description:
              "S4 (A07): apply one exact installed library pin. Resolved by Core into real capability invocations + a versioned libraryBindingRef. In P0 it must be the ONLY patch field; put parameter changes in `parameters`.",
            properties: {
              pin: {
                type: "object",
                additionalProperties: false,
                required: ["id", "version", "digest"],
                properties: {
                  id: { type: "string", minLength: 1 },
                  version: { type: "string", minLength: 1 },
                  digest: { type: "string", minLength: 1 },
                },
              },
              parameters: { type: "object" },
              mode: {
                type: "string",
                enum: ["append", "replace-group", "replace-shot"],
                default: "append",
                description:
                  "append preserves every existing group; replace-group replaces only targetGroupId; replace-shot replaces the whole invocation list.",
              },
              targetGroupId: { type: "string", minLength: 1 },
              template: { type: "string", enum: ["starter", "intro", "outro"] },
            },
          },
        },
      },
    },
    allOf: [
      {
        if: { properties: { op: { const: "remove" } }, required: ["op"] },
        then: { not: { required: ["patch"] } },
      },
      {
        if: { not: { properties: { op: { const: "remove" } }, required: ["op"] } },
        then: { required: ["patch"] },
      },
    ],
  },
  _meta: { ui: { visibility: ["model", "app"] } },
} as const satisfies ToolDescriptor;
