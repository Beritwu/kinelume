// FP18-mcp-app-workbench-ui — Workbench operation negatives (default suite, no render).
//
// Authority: node §10 (negatives: stale expected head, out-of-domain parameter, view-
// supplied truth) and ACR-FACTORY-FP18-001 §6 items 2–4.
//
// Every assertion here runs BEFORE any render: `switchRevision` and `adjustParameter`
// validate the CAS head and the FP08 parameter domain up front, so this suite exercises
// the real runtime (real store + real facade) without driving Chrome/Remotion. The
// render-dependent acceptance (changed preview frame hash) lives in the REMOTION_E2E
// suite.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

import {
  WORKBENCH_OPERATION_METHODS,
  type JsonRpcCallError,
  type SwitchRevisionResult,
  type WorkbenchProjection,
} from "@motion/mcp-app";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  TOOL_NAMES,
  assembleWorkbenchView,
  createMcpServerRuntime,
  type McpServerRuntime,
} from "../../src/index.js";

const COMPOSITION = { width: 320, height: 240, fps: 25, durationInFrames: 8 } as const;

let dataDir: string;
let runtime: McpServerRuntime;
let requestId: number;

function nextId(): number {
  requestId += 1;
  return requestId;
}

async function callTool(
  name: string,
  args: unknown,
  meta?: Record<string, unknown>,
): Promise<unknown> {
  const response = await runtime.dispatcher.dispatch({
    jsonrpc: "2.0",
    id: nextId(),
    method: "tools/call",
    params: { name, arguments: args, ...(meta !== undefined ? { _meta: meta } : {}) },
  });
  const result = response?.result as
    { content: readonly { text: string }[]; isError?: boolean } | undefined;
  const parsed = JSON.parse(result?.content[0]?.text ?? "{}") as {
    result: unknown;
    isError?: boolean;
  };
  if (result?.isError === true || parsed.isError === true) {
    throw new Error(`tool ${name} failed`);
  }
  return parsed.result;
}

function request(method: string, params: unknown): Promise<unknown> {
  return runtime.workbench.view.channel.request(method, params);
}

async function operationCode(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return (error as JsonRpcCallError).operationCode();
  }
}

async function refresh(): Promise<WorkbenchProjection> {
  return runtime.workbench.view.refresh(runtime.projectId);
}

// This suite exercises persistence. Actual Chrome frames are covered in the renderer suite.
const previewUnavailable = async (): Promise<never> => {
  throw new Error("preview unavailable");
};

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "fp18-ops-"));
  requestId = 0;
  runtime = await createMcpServerRuntime({
    dataDir,
    dbPath: join(dataDir, "store.sqlite"),
    outputDirectory: join(dataDir, "artifacts"),
    previewDirectory: join(dataDir, "preview"),
    projectComposition: COMPOSITION,
    projectSeed: 7,
    previewRender: previewUnavailable,
  });
});

afterEach(async () => {
  await runtime.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("FP18 Workbench — read-only projection (no render)", () => {
  it("reuses a brand across templates and restores its project library after restart", async () => {
    const created = (await callTool("create_shot", { durationFrames: 8 })) as {
      shot: { id: string };
      headRevisionId: string;
    };
    const base = {
      projectId: runtime.projectId,
      shotId: created.shot.id,
      packId: "sp-03-liquid-brand",
    };
    const logo = (await request("ui/import-brand-asset", {
      projectId: runtime.projectId,
      role: "logo",
      name: "northline-mark.png",
      license: "own-work",
      bytes: readFileSync(
        new URL("../../../../docs/evidence/openmotion-brand/northline-mark.png", import.meta.url),
      ).toString("base64"),
    })) as { id: string };
    const font = (await request("ui/import-brand-asset", {
      projectId: runtime.projectId,
      role: "font",
      name: "brand-square.ttf",
      license: "own-work",
      bytes: readFileSync(
        new URL(
          "../../../../packages/renderer-native/test-fixtures/brand-square.ttf",
          import.meta.url,
        ),
      ).toString("base64"),
    })) as { id: string };
    const applied = (await request("ui/apply-style-pack", {
      ...base,
      expectedHead: created.headRevisionId,
      template: "intro",
      headline: "Northwind",
      brandName: "Northwind",
      logoAssetHash: logo.id,
      fontAssetHash: font.id,
      palette: { accent: "#e97538", text: "#fff1e2" },
    })) as { headRevisionId: string; brandKit: { id: string; name: string } };
    const first = await refresh();
    const initial = first.shots.find((s) => s.id === created.shot.id)!;
    expect(
      initial.capabilities?.find((c) => c.capabilityId === "vcg.type.kinetic")?.params,
    ).toMatchObject({
      headline: "Northwind",
      accentColor: "#e97538",
      logoAssetHash: logo.id,
      fontAssetHash: font.id,
    });
    expect(initial.durationFrames).toBe(8);
    expect(first.brandKits).toEqual([applied.brandKit]);
    expect(
      await operationCode(
        request("ui/apply-style-pack", {
          ...base,
          expectedHead: created.headRevisionId,
          brandName: "Stale kit",
        }),
      ),
    ).toBe("stale-revision");
    expect((await refresh()).brandKits).toEqual([applied.brandKit]);
    await runtime.close();
    runtime = await createMcpServerRuntime({
      dataDir,
      dbPath: join(dataDir, "store.sqlite"),
      outputDirectory: join(dataDir, "artifacts"),
      previewDirectory: join(dataDir, "preview"),
      projectComposition: COMPOSITION,
      projectSeed: 7,
      previewRender: previewUnavailable,
    });
    const reopened = await refresh();
    expect(reopened.brandKits).toEqual([applied.brandKit]);
    expect(reopened.shots[0]?.stylePackId).toBe(base.packId);
    await request("ui/apply-style-pack", {
      ...base,
      expectedHead: applied.headRevisionId,
      template: "outro",
      headline: "Thank you",
      brandKitId: applied.brandKit.id,
    });
    const outro = (await refresh()).shots[0]!;
    expect(outro.durationFrames).toBe(initial.durationFrames);
    expect(
      outro.capabilities?.find((c) => c.capabilityId === "vcg.type.kinetic")?.params,
    ).toMatchObject({ headline: "Thank you", accentColor: "#e97538" });
    const current = await refresh();
    await request("ui/switch-revision", {
      projectId: runtime.projectId,
      expectedHead: current.revision,
      revision: applied.headRevisionId,
    });
    expect((await refresh()).shots[0]?.capabilities).toEqual(initial.capabilities);
  });
  it("projects Core status/shots/evidence/findings without adding a tool", async () => {
    const system = runtime.status();
    expect(system.toolCount).toBe(9);
    expect(system.hasWorkbench).toBe(true);

    const created = (await callTool("create_shot", { durationFrames: 8 })) as {
      shot: { id: string };
      headRevisionId: string;
    };
    await callTool(
      "camera_move",
      { direction: "push", durationFrames: 8 },
      { currentShotId: created.shot.id },
    );

    const projection = await refresh();
    expect(projection.status.toolCount).toBe(9);
    expect(projection.shots).toHaveLength(1);
    expect(projection.shots[0]?.capabilityCount).toBe(1);
    expect(projection.evidence).toEqual([]);
    expect(projection.revision).toBe(projection.status.headRevisionId);
  });
});

describe("FP18 Workbench — switchRevision is CAS-guarded", () => {
  it("moves the head forward/back with the right expectedHead and refuses a stale one", async () => {
    const first = (await callTool("create_shot", { durationFrames: 8 })) as {
      headRevisionId: string;
      shot: { id: string };
    };
    const second = (await callTool("create_shot", { durationFrames: 8 })) as {
      headRevisionId: string;
    };
    expect(second.headRevisionId).not.toBe(first.headRevisionId);

    const stale = await operationCode(
      request(WORKBENCH_OPERATION_METHODS.switchRevision, {
        projectId: runtime.projectId,
        revision: first.headRevisionId,
        expectedHead: "0".repeat(64),
      }),
    );
    expect(stale).toBe("stale-revision");
    // The refusal changed nothing.
    expect((await refresh()).revision).toBe(second.headRevisionId);

    const moved = (await request(WORKBENCH_OPERATION_METHODS.switchRevision, {
      projectId: runtime.projectId,
      revision: first.headRevisionId,
      expectedHead: second.headRevisionId,
    })) as SwitchRevisionResult;
    expect(moved.headRevisionId).toBe(first.headRevisionId);
    expect((await refresh()).revision).toBe(first.headRevisionId);
  });
});

describe("FP18 Workbench — adjustParameter validates the FP08 domain and the CAS head", () => {
  it("refuses an out-of-domain enum value and an out-of-range number before any write", async () => {
    const created = (await callTool("create_shot", { durationFrames: 8 })) as {
      shot: { id: string };
      headRevisionId: string;
    };
    await callTool(
      "camera_move",
      { direction: "push", durationFrames: 8 },
      { currentShotId: created.shot.id },
    );
    const head = (await refresh()).revision;

    const badEnum = await operationCode(
      request(WORKBENCH_OPERATION_METHODS.adjustParameter, {
        projectId: runtime.projectId,
        shotId: created.shot.id,
        capabilityParam: "direction",
        value: "sideways",
        expectedHead: head,
      }),
    );
    expect(badEnum).toBe("out-of-domain-parameter");

    const badRange = await operationCode(
      request(WORKBENCH_OPERATION_METHODS.adjustParameter, {
        projectId: runtime.projectId,
        shotId: created.shot.id,
        capabilityParam: "amount",
        value: 5,
        expectedHead: head,
      }),
    );
    expect(badRange).toBe("out-of-domain-parameter");

    // No write happened: the head is unchanged.
    expect((await refresh()).revision).toBe(head);
  });

  it("refuses a stale expected head before any write", async () => {
    const created = (await callTool("create_shot", { durationFrames: 8 })) as {
      shot: { id: string };
    };
    await callTool(
      "camera_move",
      { direction: "push", durationFrames: 8 },
      { currentShotId: created.shot.id },
    );
    const head = (await refresh()).revision;

    const stale = await operationCode(
      request(WORKBENCH_OPERATION_METHODS.adjustParameter, {
        projectId: runtime.projectId,
        shotId: created.shot.id,
        capabilityParam: "direction",
        value: "pull",
        expectedHead: "0".repeat(64),
      }),
    );
    expect(stale).toBe("stale-revision");
    expect((await refresh()).revision).toBe(head);
  });
});

describe("FP18 Workbench — the View may not supply Core truth (AI-02)", () => {
  it("refuses a getProjection request carrying a field the View does not own", async () => {
    const code = await operationCode(
      request(WORKBENCH_OPERATION_METHODS.getProjection, {
        projectId: runtime.projectId,
        head: "forged",
      }),
    );
    expect(code).toBe("view-supplied-truth");
  });
});

describe("FP18 Workbench — reopen reproduces state solely from Core", () => {
  it("a fresh View reads the same projection from Core", async () => {
    await callTool("create_shot", { durationFrames: 8 });
    const original = await refresh();
    const reopened = assembleWorkbenchView({
      dispatcher: runtime.dispatcher,
      toolVocabulary: TOOL_NAMES,
      nonce: randomUUID(),
    });
    const reproduced = await reopened.view.refresh(runtime.projectId);
    expect(reproduced.revision).toBe(original.revision);
    expect(reproduced.shots.map((shot) => shot.id)).toEqual(original.shots.map((shot) => shot.id));
    expect(reproduced.status).toStrictEqual(original.status);
  });
});
