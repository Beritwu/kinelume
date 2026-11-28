// S4 (VM-REQ-RUNTIME-ASSET-SEPARATION-001 A07/RA-08) — the standard model MCP
// flow really consumes an exact pin, and the Workbench applies through the SAME
// Core atomic entry:
//
//   tools/list (9 frozen tools) -> find_recipe (exact pin + parameter schema)
//   -> update_shot.patch.libraryItem -> real invocations + libraryBindingRef.
//
// No `ui_*` tool is invoked by the model path; the Workbench path is exercised
// separately through the app-only route.
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { PreviewRenderPort } from "@motion/core";
import {
  computeLibraryPayloadDigest,
  type LibraryPayloadV2,
  type LocalAssetLibrary,
  type LibraryProvenance,
  type LibraryPublicationEnvelopeV2,
  type RecipeContent,
} from "@motion/core";
import { createCasByteStore, openProjectStore } from "@motion/project-store";
import {
  MCP_APP_HTML_MIME_TYPE,
  MCP_UI_EXTENSION_ID,
  WORKBENCH_APP_TOOL_NAMES,
} from "@motion/mcp-app";
import { afterEach, describe, expect, it } from "vitest";

import type { McpServerRuntime } from "../../composition/contract.js";
import { createMcpServerRuntime } from "../../composition/root.js";
import type { JsonRpcResponse } from "../../server/jsonrpc.js";
import { modelVisibleToolsListResponse } from "../../tools/visibility.js";

const deterministicPreviewRender: PreviewRenderPort = async (request) => {
  const workDirectory = await mkdtemp(join(tmpdir(), "vm-s4-prev-"));
  const digest = createHash("sha256").update(request.shotId).digest("hex");
  return {
    workDirectory,
    output: {
      kind: "frames",
      rendererId: "remotion",
      rendererVersion: "1.0.0",
      preview_mode: request.preview_mode,
      reference_eligible: true,
      diagnostics: [],
      startFrame: 0,
      endFrame: 1,
      frames: [{ frame: 0, format: "png", contentHash: `sha256:${digest}`, diagnostics: [] }],
    },
  };
};

const PROVENANCE: LibraryProvenance = {
  sourceUrl: "https://example.com/s4-model",
  upstreamRef: "s4-model-commit",
  license: "MIT",
  attribution: "S4 model-entry package",
};

interface CasFixture {
  readonly bytes: Map<string, Uint8Array>;
  add(text: string): string;
}

function makeCasFixture(): CasFixture {
  const bytes = new Map<string, Uint8Array>();
  return {
    bytes,
    add(text) {
      const encoded = new TextEncoder().encode(text);
      const ref = `sha256:${createHash("sha256").update(encoded).digest("hex")}`;
      bytes.set(ref, encoded);
      return ref;
    },
  };
}

function recipePayload(id: string, requires?: LibraryPayloadV2["requires"]): LibraryPayloadV2 {
  const content: RecipeContent = {
    kind: "recipe",
    instances: [
      {
        instanceId: "headline",
        capabilityId: "vcg.type.kinetic",
        params: { width: 1280, height: 720, headline: `Model ${id}` },
      },
    ],
    bindings: [{ slot: "headline", instanceId: "headline", parameter: "headline" }],
  };
  return {
    schemaVersion: 2,
    kind: "recipe",
    requires: requires ?? { adapterId: "remotion", schemaVersion: 2 },
    dependencies: [],
    parameters: [
      { name: "headline", type: "string", defaultValue: `Model ${id}` },
      { name: "accent", type: "color", defaultValue: "#5566cc" },
    ],
    content,
    provenance: PROVENANCE,
    declaredScope: { kind: "global" },
  };
}

function envelopeFor(
  id: string,
  payload: LibraryPayloadV2,
  evidenceRef: string,
): LibraryPublicationEnvelopeV2 {
  const digest = computeLibraryPayloadDigest(payload);
  return {
    pin: { id, version: "1.0.0", digest },
    kind: "recipe",
    title: id,
    description: `S4 model-entry ${id}`,
    tags: ["s4", id],
    payload,
    proof: {
      candidateDigest: digest,
      passed: true,
      checks: ["s4-real-evidence"],
      verifiedAt: "2026-11-28T00:00:00.000Z",
      evidenceRefs: [evidenceRef],
    },
  };
}

interface ModelCallOutcome<T> {
  readonly isError?: boolean;
  readonly code?: string;
  readonly message?: string;
  readonly result?: T;
}

describe("S4 RA-08 — model-visible library pin consumption and typed gaps", () => {
  const dirs: string[] = [];
  const runtimes: McpServerRuntime[] = [];

  afterEach(async () => {
    for (const runtime of runtimes.splice(0)) {
      await runtime.close();
    }
    for (const dir of dirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  async function bootRuntime(
    withUiExtension = false,
  ): Promise<{ runtime: McpServerRuntime; dataDir: string }> {
    const dataDir = await mkdtemp(join(tmpdir(), "vm-s4-mcp-"));
    dirs.push(dataDir);
    const runtime = await createMcpServerRuntime({
      dataDir,
      projectComposition: { width: 640, height: 360, fps: 30, durationInFrames: 90 },
      previewRender: deterministicPreviewRender,
      // Keep the production assembly (real motionScene CAS root) but skip the
      // kinocut-backed render step; this test never renders.
    });
    runtimes.push(runtime);
    await runtime.dispatcher.dispatch({
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: {
        capabilities: withUiExtension
          ? { extensions: { [MCP_UI_EXTENSION_ID]: { mimeTypes: [MCP_APP_HTML_MIME_TYPE] } } }
          : {},
      },
    });
    return { runtime, dataDir };
  }

  function libraryOf(runtime: McpServerRuntime): LocalAssetLibrary {
    if (runtime.assetLibrary === undefined) {
      throw new Error("runtime has no Asset Library");
    }
    return runtime.assetLibrary;
  }

  async function callModel<T>(
    runtime: McpServerRuntime,
    id: number,
    name: string,
    args: Record<string, unknown>,
    meta?: Record<string, unknown>,
  ): Promise<ModelCallOutcome<T>> {
    const response = (await runtime.dispatcher.dispatch({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        ...(meta !== undefined ? { _meta: meta } : {}),
      },
    })) as JsonRpcResponse;
    const text = (response.result as { content: { text: string }[] }).content[0]?.text ?? "{}";
    return JSON.parse(text) as ModelCallOutcome<T>;
  }

  async function callApp<T>(
    runtime: McpServerRuntime,
    id: number,
    name: string,
    args: Record<string, unknown>,
  ): Promise<T> {
    const response = (await runtime.dispatcher.dispatch({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args, _meta: { caller: "app" } },
    })) as JsonRpcResponse;
    const text = (response.result as { content: { text: string }[] }).content[0]?.text ?? "{}";
    return JSON.parse(text) as T;
  }

  async function createShot(runtime: McpServerRuntime, id: number) {
    const created = await callModel<{
      shot: { id: string };
      headRevisionId: string;
    }>(runtime, id, "create_shot", { durationFrames: 60 });
    if (created.result === undefined) {
      throw new Error(`create_shot failed: ${created.code ?? created.message ?? "unknown"}`);
    }
    return created.result;
  }

  async function listShots(runtime: McpServerRuntime, id: number) {
    const listed = await callModel<{
      headRevisionId: string;
      shots: { id: string; capability?: unknown[]; libraryBindingRef?: string }[];
    }>(runtime, id, "list_shots", {});
    if (listed.result === undefined) {
      throw new Error(`list_shots failed: ${listed.code ?? listed.message ?? "unknown"}`);
    }
    return listed.result;
  }

  it("tools/list stays frozen at nine tools and exposes the libraryItem extension", async () => {
    const { runtime } = await bootRuntime();
    const response = (await runtime.dispatcher.dispatch({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    })) as JsonRpcResponse;
    const tools = (response.result as { tools: readonly { name: string; inputSchema: unknown }[] })
      .tools;
    expect(tools).toHaveLength(9);
    expect(tools.map((tool) => tool.name)).toEqual(
      modelVisibleToolsListResponse().tools.map((tool) => tool.name),
    );
    expect(tools.map((tool) => tool.name).some((name) => name.startsWith("ui_"))).toBe(false);

    const updateShot = tools.find((tool) => tool.name === "update_shot");
    const patch = (
      updateShot?.inputSchema as { properties: { patch: { properties: Record<string, unknown> } } }
    ).properties.patch;
    expect(Object.keys(patch.properties)).toContain("libraryItem");
  });

  it("find_recipe -> update_shot.patch.libraryItem stores real instances + binding ref", async () => {
    const { runtime, dataDir } = await bootRuntime();
    const cas = makeCasFixture();
    const evidenceRef = cas.add("s4-model-evidence");
    const id = "s4.model-applied";
    const payload = recipePayload(id);
    const envelope = envelopeFor(id, payload, evidenceRef);
    libraryOf(runtime).publishPackage(envelope);
    libraryOf(runtime).installPackage(
      envelope.pin,
      { adapters: ["remotion"], rigFamilies: [] },
      {},
      { readCasObject: (ref) => cas.bytes.get(ref) ?? null },
    );

    // 1) create a shot with the frozen model tool.
    const created = await createShot(runtime, 10);

    // 2) find_recipe returns the EXACT pin + declared parameter schema/usage.
    const found = await callModel<{
      recipes: readonly unknown[];
      libraryItems?: readonly {
        pin: { id: string; version: string; digest: string };
        kind: string;
        status: string;
        parameters: readonly { name: string }[];
        usage: {
          tool: string;
          arguments: { patch: { libraryItem: { pin: { digest: string } } } };
        };
      }[];
      assetGap?: { gapKind: string };
    }>(
      runtime,
      11,
      "find_recipe",
      { query: id },
      {
        projectId: runtime.projectId,
        headRevisionId: created.headRevisionId,
      },
    );
    const candidates = found.result?.libraryItems ?? [];
    const candidate = candidates.find((entry) => entry.pin.id === id);
    expect(candidate).toBeDefined();
    expect(candidate?.pin).toEqual(envelope.pin);
    expect(candidate?.status).toBe("ready");
    expect(candidate?.parameters.map((slot) => slot.name)).toEqual(["headline", "accent"]);
    expect(candidate?.usage.tool).toBe("update_shot");
    expect(candidate?.usage.arguments.patch.libraryItem.pin.digest).toBe(envelope.pin.digest);
    expect(found.result?.assetGap).toBeUndefined();

    // 3) apply the exact pin through the MODEL tool (no `ui_*` call).
    const applied = await callModel<{
      shot: {
        id: string;
        libraryBindingRef?: string;
        capability?: {
          capabilityId: string;
          instanceId?: string;
          groupId?: string;
          seedPolicy?: string;
          params: Record<string, unknown>;
        }[];
      };
      headRevisionId: string;
      libraryApplication?: {
        groupId: string;
        revisionId: string;
        instanceIds: readonly string[];
        idempotent: boolean;
      };
    }>(
      runtime,
      12,
      "update_shot",
      {
        shotId: created.shot.id,
        op: "patch",
        patch: {
          libraryItem: {
            pin: envelope.pin,
            parameters: { headline: "Applied by the model" },
            mode: "append",
          },
        },
      },
      {
        projectId: runtime.projectId,
        headRevisionId: created.headRevisionId,
        applicationToken: "model-apply-token-1",
      },
    );
    expect(applied.isError).toBe(false);
    const application = applied.result?.libraryApplication;
    expect(application).toBeDefined();
    expect(application?.idempotent).toBe(false);
    expect(applied.result?.headRevisionId).toBe(application?.revisionId);
    const shot = applied.result?.shot;
    expect(shot?.libraryBindingRef).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(shot?.capability?.[0]).toMatchObject({
      capabilityId: "vcg.type.kinetic",
      instanceId: application?.instanceIds[0],
      groupId: application?.groupId,
      seedPolicy: "instance-id-v1",
      params: { headline: "Applied by the model" },
    });

    // The binding document is readable from the host CAS.
    const dbPath = join(dataDir, "motion-mcp.sqlite");
    const connection = openProjectStore(dbPath);
    try {
      const bytes = createCasByteStore(connection, join(dataDir, "cas")).readObject(
        shot!.libraryBindingRef!,
      );
      const binding = JSON.parse(new TextDecoder().decode(bytes)) as {
        schemaVersion: number;
        groups: readonly { pin: { id: string; digest: string }; instanceIds: readonly string[] }[];
      };
      expect(binding.schemaVersion).toBe(1);
      expect(binding.groups).toHaveLength(1);
      expect(binding.groups[0]?.pin.digest).toBe(envelope.pin.digest);
    } finally {
      connection.close();
    }

    // 4) a retry with the SAME token but the OLD head returns the original
    // application instead of double-appending (A06/A07).
    const retried = await callModel<{
      headRevisionId: string;
      libraryApplication?: {
        revisionId: string;
        idempotent: boolean;
        instanceIds: readonly string[];
      };
    }>(
      runtime,
      13,
      "update_shot",
      {
        shotId: created.shot.id,
        op: "patch",
        patch: {
          libraryItem: {
            pin: envelope.pin,
            parameters: { headline: "Applied by the model" },
            mode: "append",
          },
        },
      },
      {
        projectId: runtime.projectId,
        headRevisionId: created.headRevisionId, // stale on purpose
        applicationToken: "model-apply-token-1",
      },
    );
    expect(retried.isError).toBe(false);
    expect(retried.result?.libraryApplication?.idempotent).toBe(true);
    expect(retried.result?.libraryApplication?.revisionId).toBe(application?.revisionId);

    const current = await listShots(runtime, 14);
    const shotNow = current.shots.find((entry) => entry.id === created.shot.id);
    expect(shotNow?.capability).toHaveLength(1);
    expect(shotNow?.libraryBindingRef).toBe(shot?.libraryBindingRef);
  });

  it("classifies a genuine miss as missing-asset and an unusable install as incompatible-runtime", async () => {
    const { runtime } = await bootRuntime();

    const miss = await callModel<{ assetGap?: { gapKind: string; recommendedAction: string } }>(
      runtime,
      20,
      "find_recipe",
      { query: "zzzz-no-such-capability" },
    );
    expect(miss.result?.assetGap?.gapKind).toBe("missing-asset");
    expect(miss.result?.assetGap?.recommendedAction).toBe("escalate-to-director-model");

    const cas = makeCasFixture();
    const evidenceRef = cas.add("s4-incompatible-evidence");
    const id = "s4.incompatible";
    const envelope = envelopeFor(
      id,
      recipePayload(id, { adapterId: "remotion", schemaVersion: 2, minAdapterBuild: "999.0.0" }),
      evidenceRef,
    );
    libraryOf(runtime).publishPackage(envelope);
    expect(() =>
      libraryOf(runtime).installPackage(
        envelope.pin,
        { adapters: ["remotion"], rigFamilies: [], adapterBuild: "1.0.0" },
        {},
        { readCasObject: (ref) => cas.bytes.get(ref) ?? null },
      ),
    ).toThrow();

    const incompatible = await callModel<{
      libraryItems?: readonly { pin: { id: string }; status: string }[];
      assetGap?: { gapKind: string; recommendedAction: string };
    }>(runtime, 21, "find_recipe", { query: id });
    const candidate = incompatible.result?.libraryItems?.find((entry) => entry.pin.id === id);
    expect(candidate?.status).toBe("incompatible");
    expect(incompatible.result?.assetGap?.gapKind).toBe("incompatible-runtime");
    expect(incompatible.result?.assetGap?.recommendedAction).toBe("upgrade-runtime");
  });

  it("the Workbench applies through the same Core atomic entry", async () => {
    const { runtime } = await bootRuntime(true);
    const cas = makeCasFixture();
    const evidenceRef = cas.add("s4-workbench-evidence");
    const id = "s4.workbench-applied";
    const envelope = envelopeFor(id, recipePayload(id), evidenceRef);
    libraryOf(runtime).publishPackage(envelope);
    libraryOf(runtime).installPackage(
      envelope.pin,
      { adapters: ["remotion"], rigFamilies: [] },
      {},
      { readCasObject: (ref) => cas.bytes.get(ref) ?? null },
    );

    const created = await createShot(runtime, 30);
    const pin = `${envelope.pin.id}@${envelope.pin.version}@${envelope.pin.digest}`;
    const applied = await callApp<{
      headRevisionId: string;
      groupId: string;
      instanceIds: readonly string[];
      libraryBindingRef: string;
    }>(runtime, 31, WORKBENCH_APP_TOOL_NAMES.applyLibraryItem, {
      projectId: runtime.projectId,
      shotId: created.shot.id,
      pin,
      expectedHead: created.headRevisionId,
    });
    expect(applied.groupId.length).toBeGreaterThan(0);
    expect(applied.instanceIds.length).toBeGreaterThan(0);
    expect(applied.libraryBindingRef).toMatch(/^sha256:[0-9a-f]{64}$/);

    const listed = await listShots(runtime, 32);
    const shot = listed.shots.find((entry) => entry.id === created.shot.id);
    expect(shot?.libraryBindingRef).toBe(applied.libraryBindingRef);
    expect(shot?.capability).toHaveLength(1);
    expect(listed.headRevisionId).toBe(applied.headRevisionId);
  });
});
