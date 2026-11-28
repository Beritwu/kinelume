// FP01-FIX-01-session-admission-corrections — finding A real-production tests.
//
// The FP01 admission was correct in `callTool`, but the production entry point
// (`contextForCall` in this composition root) collapsed an *explicitly blank*
// `_meta.projectId` / `_meta.headRevisionId` into the host default before the
// admission ever saw it: `_meta {projectId: "", headRevisionId: ""}` therefore
// created a shot (0->1) instead of being rejected. These tests drive the real
// production dispatcher (`createMcpServerRuntime().dispatcher`, `tools/call`)
// and assert (a) every explicit-blank field is rejected `unauthenticated` with
// no state change, and (b) a fully *omitted* field still resolves from the host
// configuration (workspace project / current stored head).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  resolveRendererAdapter,
  type ContentHash,
  type RendererAdapter,
} from "@motion/core";
import {
  getProjectHead,
  openProjectStore,
  sha256Prefixed,
  type ProjectStoreConnection,
} from "@motion/project-store";

import {
  createMcpServerRuntime,
} from "./root.js";
import type { McpServerRuntime } from "./contract.js";

const RENDERER_VERSION = "test-1.0.0";

const remotionAdapter: RendererAdapter = resolveRendererAdapter({
  rendererId: "remotion",
  rendererVersion: RENDERER_VERSION,
  capabilities: { still: true, range: true, video: false },
  async renderStill(frame: number) {
    return {
      rendererId: "remotion",
      rendererVersion: RENDERER_VERSION,
      preview_mode: "same_pipeline_lowq",
      reference_eligible: true,
      diagnostics: [],
      kind: "still",
      frame,
      contentHash: sha256Prefixed(`still:${frame}`) as ContentHash,
      format: "png",
    };
  },
  async renderRange(startFrame: number, endFrame: number) {
    return {
      rendererId: "remotion",
      rendererVersion: RENDERER_VERSION,
      preview_mode: "same_pipeline_lowq",
      reference_eligible: true,
      diagnostics: [],
      kind: "frames",
      startFrame,
      endFrame,
      frames: [],
    };
  },
});

interface ToolCallEnvelope {
  readonly content: readonly { readonly type: string; readonly text: string }[];
  readonly isError?: boolean;
}

interface ParsedOutcome {
  readonly isError: boolean;
  readonly code?: string;
  readonly result?: unknown;
}

let dataDir: string;
let dbPath: string;
let runtime: McpServerRuntime;
let observer: ProjectStoreConnection;

/** Call the production dispatcher's `tools/call` and parse the tool envelope. */
async function callToolViaDispatcher(
  name: string,
  args: unknown,
  meta?: unknown,
  options: { readonly omitMeta?: boolean } = {},
): Promise<ParsedOutcome> {
  const params: Record<string, unknown> = { name, arguments: args };
  if (options.omitMeta !== true) {
    params["_meta"] = meta;
  }
  const response = await runtime.dispatcher.dispatch({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params,
  });
  const envelope = response?.result as ToolCallEnvelope | undefined;
  if (envelope === undefined) {
    throw new Error("tools/call returned no result envelope");
  }
  const parsed = JSON.parse(envelope.content[0]?.text ?? "{}") as {
    isError?: boolean;
    code?: string;
    result?: unknown;
  };
  return {
    isError: envelope.isError === true || parsed.isError === true,
    ...(parsed.code !== undefined ? { code: parsed.code } : {}),
    ...(parsed.result !== undefined ? { result: parsed.result } : {}),
  };
}

/** Full mutable state of one project, read from an independent connection. */
function stateOf(projectId: string): string {
  const shots = observer.db
    .prepare(
      `SELECT id, project_id, order_index, start_frame, duration_frames FROM shots
        WHERE project_id = ? ORDER BY id`,
    )
    .all(projectId);
  const head =
    observer.db
      .prepare("SELECT project_id, revision_id, updated_at FROM project_heads WHERE project_id = ?")
      .get(projectId) ?? null;
  const revisions = observer.db
    .prepare("SELECT revision_id FROM project_revisions WHERE project_id = ? ORDER BY revision_id")
    .all(projectId);
  return JSON.stringify({ shots, head, revisions });
}

function workspaceHead(): string {
  return getProjectHead(observer, runtime.projectId)?.revisionId ?? "";
}

function shotCount(projectId: string): number {
  const row = observer.db
    .prepare("SELECT COUNT(*) AS n FROM shots WHERE project_id = ?")
    .get(projectId) as { n: number };
  return row.n;
}

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "motion-fp01-fix01-"));
  dbPath = join(dataDir, "store.sqlite");
  runtime = await createMcpServerRuntime({
    dataDir,
    dbPath,
    adapters: [remotionAdapter],
    outputDirectory: join(dataDir, "artifacts"),
    now: () => 0,
  });
  observer = openProjectStore(dbPath);
});

afterEach(async () => {
  observer.close();
  await runtime.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("FP01-FIX-01 A — an explicitly blank identity field is rejected", () => {
  it("rejects explicit projectId \"\" with unauthenticated and no state change", async () => {
    const before = stateOf(runtime.projectId);
    const outcome = await callToolViaDispatcher(
      "create_shot",
      { durationFrames: 30 },
      { projectId: "", headRevisionId: workspaceHead() },
    );
    expect(outcome).toMatchObject({ isError: true, code: "unauthenticated" });
    expect("result" in outcome).toBe(false);
    expect(stateOf(runtime.projectId)).toBe(before);
    expect(shotCount(runtime.projectId)).toBe(0);
  });

  it("rejects explicit headRevisionId \"\" with unauthenticated and no state change", async () => {
    const before = stateOf(runtime.projectId);
    const outcome = await callToolViaDispatcher(
      "create_shot",
      { durationFrames: 30 },
      { projectId: runtime.projectId, headRevisionId: "" },
    );
    expect(outcome).toMatchObject({ isError: true, code: "unauthenticated" });
    expect("result" in outcome).toBe(false);
    expect(stateOf(runtime.projectId)).toBe(before);
    expect(shotCount(runtime.projectId)).toBe(0);
  });

  it("rejects both fields blank with unauthenticated and no state change", async () => {
    const before = stateOf(runtime.projectId);
    const outcome = await callToolViaDispatcher(
      "create_shot",
      { durationFrames: 30 },
      { projectId: "", headRevisionId: "" },
    );
    expect(outcome).toMatchObject({ isError: true, code: "unauthenticated" });
    expect(stateOf(runtime.projectId)).toBe(before);
    expect(shotCount(runtime.projectId)).toBe(0);
  });

  it("rejects all-whitespace fields with unauthenticated and no state change", async () => {
    const before = stateOf(runtime.projectId);
    const outcome = await callToolViaDispatcher(
      "create_shot",
      { durationFrames: 30 },
      { projectId: "   ", headRevisionId: "   " },
    );
    expect(outcome).toMatchObject({ isError: true, code: "unauthenticated" });
    expect(stateOf(runtime.projectId)).toBe(before);
    expect(shotCount(runtime.projectId)).toBe(0);
  });
});

describe("FP01-FIX-01 A — an omitted identity field still adopts the host default", () => {
  it("adopts the workspace project and stored head when _meta is omitted entirely", async () => {
    const outcome = await callToolViaDispatcher(
      "create_shot",
      { durationFrames: 30 },
      undefined,
      { omitMeta: true },
    );
    expect(outcome.isError).toBe(false);
    expect(shotCount(runtime.projectId)).toBe(1);
  });

  it("adopts the workspace project when only projectId is omitted", async () => {
    const outcome = await callToolViaDispatcher(
      "create_shot",
      { durationFrames: 30 },
      { headRevisionId: workspaceHead() },
    );
    expect(outcome.isError).toBe(false);
    expect(shotCount(runtime.projectId)).toBe(1);
  });

  it("adopts the current stored head when only headRevisionId is omitted", async () => {
    const outcome = await callToolViaDispatcher(
      "create_shot",
      { durationFrames: 30 },
      { projectId: runtime.projectId },
    );
    expect(outcome.isError).toBe(false);
    expect(shotCount(runtime.projectId)).toBe(1);
  });
});
