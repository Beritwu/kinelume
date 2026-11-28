// N10-01-e2e-vertical-slice-wiring + ACR-MCP-APP-A4 — the single MCP JSON-RPC entry point.
//
// Authority:
//   - docs/construction/N10-integration-closure/N10-01-e2e-vertical-slice-wiring.md §6.1/§6.4
//   - docs/construction/ARCHITECTURE.md §2.1 AI-03 and AI-04
//   - docs/construction/architecture-changes/ACR-MCP-APP-A4.md §6 item 1
//
// Standard MCP model clients (`initialize` without `io.modelcontextprotocol/ui`)
// receive the 100% byte-identical 9-tool surface (`modelVisibleToolsListResponse`).
// SEP-1865 MCP Apps hosts declaring `extensions["io.modelcontextprotocol/ui"]`
// additionally receive `resources` capability (`ui://motion/workbench`,
// `text/html;profile=mcp-app`) and `visibility: ["app"]` `ui_*` tool routing.
import type { AgentFacade } from "@motion/core/agent-facade";
import {
  MCP_APP_HTML_MIME_TYPE,
  MCP_UI_EXTENSION_ID,
  WORKBENCH_APP_TOOL_NAMES,
  WORKBENCH_RESOURCE_URI,
  appToolNameToWorkbenchMethod,
} from "@motion/mcp-app";

import { callTool } from "../gateway/index.js";
import type { TranslationContext } from "../gateway/translate/contract.js";
import { modelVisibleToolsListResponse } from "../tools/visibility.js";
import type {
  ReviewImageContentPort,
  McpContentBlock,
  McpImageToolResult,
} from "./review-image.js";

/** The MCP protocol revision this server speaks. */
export const MCP_PROTOCOL_VERSION = "2024-11-05";

export interface SessionMeta {
  readonly projectId?: string;
  readonly headRevisionId?: string;
  readonly currentShotId?: string;
  /**
   * S4 (A07): host-supplied idempotency token for one logical library
   * application. Retried network calls reuse it; an explicit re-apply is a new
   * token. Never inferred from "same parameters".
   */
  readonly applicationToken?: string;
}

export interface JsonRpcRequest {
  readonly jsonrpc?: unknown;
  readonly id?: unknown;
  readonly method?: unknown;
  readonly params?: unknown;
}

export interface JsonRpcErrorObject {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

export interface JsonRpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: string | number | null;
  readonly result?: unknown;
  readonly error?: JsonRpcErrorObject;
}

export type JsonRpcDispatchResult = JsonRpcResponse | null;

export const JSON_RPC_ERROR_CODES = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
} as const;

export interface JsonRpcServerInfo {
  readonly name: string;
  readonly version: string;
}

export interface AppOnlyOperationRouter {
  handles(method: string): boolean;
  handle(method: string, params: unknown): Promise<unknown>;
}

/**Rendered MCP App HTML resource returned for `resources/read` (`ui://motion/workbench`). */
export interface WorkbenchResourcePayload {
  readonly uri: string;
  readonly mimeType: string;
  readonly text: string;
  readonly csp: string;
}

/** JSON-RPC error code for a refused app-only operation (server-defined range). */
export const APP_ONLY_ERROR_CODE = -32010;

const UI_ANNOTATED_MODEL_TOOLS: ReadonlySet<string> = new Set([
  "create_shot",
  "update_shot",
  "list_shots",
  "validate",
  "render",
]);

interface AppOnlyToolDescriptor {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly _meta: {
    readonly ui: {
      readonly resourceUri: string;
      readonly visibility: readonly ["app"];
    };
  };
}

const APP_ONLY_TOOL_DESCRIPTORS: readonly AppOnlyToolDescriptor[] = Object.freeze([
  {
    name: WORKBENCH_APP_TOOL_NAMES.getProjection,
    description: "App-only: read the latest truth-free Workbench projection from Core.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectId"],
      properties: { projectId: { type: "string" } },
    },
    _meta: { ui: { resourceUri: WORKBENCH_RESOURCE_URI, visibility: ["app"] } },
  },
  {
    name: WORKBENCH_APP_TOOL_NAMES.switchRevision,
    description: "App-only: switch/rollback head revision with CAS guard.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectId", "revision", "expectedHead"],
      properties: {
        projectId: { type: "string" },
        revision: { type: "string" },
        expectedHead: { type: "string" },
      },
    },
    _meta: { ui: { resourceUri: WORKBENCH_RESOURCE_URI, visibility: ["app"] } },
  },
  {
    name: WORKBENCH_APP_TOOL_NAMES.adjustParameter,
    description: "App-only: commit a bounded capability parameter edit into a new CAS revision.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectId", "shotId", "capabilityParam", "value", "expectedHead"],
      properties: {
        projectId: { type: "string" },
        shotId: { type: "string" },
        capabilityId: { type: "string" },
        capabilityParam: { type: "string" },
        value: {},
        expectedHead: { type: "string" },
      },
    },
    _meta: { ui: { resourceUri: WORKBENCH_RESOURCE_URI, visibility: ["app"] } },
  },
  {
    name: WORKBENCH_APP_TOOL_NAMES.listStylePacks,
    description: "App-only: list certified pure-data Style Packs.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { projectId: { type: "string" } },
    },
    _meta: { ui: { resourceUri: WORKBENCH_RESOURCE_URI, visibility: ["app"] } },
  },
  ...(
    [
      {
        name: WORKBENCH_APP_TOOL_NAMES.importBrandAsset,
        description: "Import a local logo or font into the project's asset store.",
        roles: ["logo", "font"],
        maxLength: 11184812,
      },
      {
        name: WORKBENCH_APP_TOOL_NAMES.importClipAsset,
        description: "Import local image, video or WAV audio for a Scene Studio clip.",
        roles: ["image", "video", "audio"],
        maxLength: 44739244,
      },
    ] as const
  ).map(
    ({ name, description, roles, maxLength }) =>
      ({
        name,
        description,
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["projectId", "role", "name", "license", "bytes"],
          properties: {
            projectId: { type: "string" },
            role: { enum: roles },
            name: { type: "string", maxLength: 128 },
            license: { type: "string", maxLength: 256 },
            bytes: { type: "string", maxLength },
          },
        },
        _meta: { ui: { resourceUri: WORKBENCH_RESOURCE_URI, visibility: ["app"] } },
      }) as const,
  ),
  {
    name: WORKBENCH_APP_TOOL_NAMES.applyStylePack,
    description: "App-only: apply a certified Style Pack starter preset in a new CAS revision.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectId", "shotId", "packId", "expectedHead"],
      properties: {
        projectId: { type: "string" },
        shotId: { type: "string" },
        packId: { type: "string" },
        expectedHead: { type: "string" },
        template: { enum: ["intro", "outro"] },
        headline: { type: "string", minLength: 1, maxLength: 500 },
        subhead: { type: "string", maxLength: 1000 },
        accent: { type: "string", pattern: "^#[0-9A-Fa-f]{6}$" },
        brandKitId: { type: "string" },
        brandName: { type: "string", minLength: 1, maxLength: 80 },
        logoAssetHash: { type: "string", pattern: "^sha256:[0-9a-f]{64}$" },
        fontAssetHash: { type: "string", pattern: "^sha256:[0-9a-f]{64}$" },
        palette: {
          type: "object",
          additionalProperties: false,
          patternProperties: {
            "^(background|surface|primary|secondary|accent|text)$": {
              type: "string",
              pattern: "^#[0-9A-Fa-f]{6}$",
            },
          },
        },
      },
    },
    _meta: { ui: { resourceUri: WORKBENCH_RESOURCE_URI, visibility: ["app"] } },
  },
  {
    name: WORKBENCH_APP_TOOL_NAMES.previewShot,
    description: "App-only: trigger an S-layer FP16 preview without mutating Project truth.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectId", "shotId"],
      properties: {
        projectId: { type: "string" },
        shotId: { type: "string" },
      },
    },
    _meta: { ui: { resourceUri: WORKBENCH_RESOURCE_URI, visibility: ["app"] } },
  },
  {
    name: WORKBENCH_APP_TOOL_NAMES.validateShot,
    description: "App-only: run Verifier checks on a Shot.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectId", "shotId"],
      properties: {
        projectId: { type: "string" },
        shotId: { type: "string" },
      },
    },
    _meta: { ui: { resourceUri: WORKBENCH_RESOURCE_URI, visibility: ["app"] } },
  },
  {
    name: WORKBENCH_APP_TOOL_NAMES.sceneGet,
    description:
      "App-only: read the active Shot's MotionScene, frame RenderTree, and edit journal.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectId"],
      properties: {
        projectId: { type: "string" },
        shotId: { type: "string" },
        compositionId: { type: "string" },
        frame: { type: "number" },
      },
    },
    _meta: { ui: { resourceUri: WORKBENCH_RESOURCE_URI, visibility: ["app"] } },
  },
  {
    name: WORKBENCH_APP_TOOL_NAMES.sceneEdit,
    description: "App-only: commit typed Scene Studio operations into a CAS-guarded revision.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectId", "shotId", "expectedRevision", "opId", "ops"],
      properties: {
        projectId: { type: "string" },
        shotId: { type: "string" },
        compositionId: { type: "string" },
        expectedRevision: { type: "string" },
        opId: { type: "string" },
        groupId: { type: "string" },
        ops: { type: "array", items: { type: "object" } },
        initStarter: { type: "boolean" },
      },
    },
    _meta: { ui: { resourceUri: WORKBENCH_RESOURCE_URI, visibility: ["app"] } },
  },
  {
    name: WORKBENCH_APP_TOOL_NAMES.sceneUndo,
    description: "App-only: perform guarded field-level human Undo on a Shot's MotionScene.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectId", "shotId", "opId"],
      properties: {
        projectId: { type: "string" },
        shotId: { type: "string" },
        expectedRevision: { type: "string" },
        opId: { type: "string" },
        targetOpId: { type: "string" },
      },
    },
    _meta: { ui: { resourceUri: WORKBENCH_RESOURCE_URI, visibility: ["app"] } },
  },
  {
    name: WORKBENCH_APP_TOOL_NAMES.sceneRedo,
    description: "App-only: perform guarded field-level human Redo on a Shot's MotionScene.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectId", "shotId", "opId"],
      properties: {
        projectId: { type: "string" },
        shotId: { type: "string" },
        expectedRevision: { type: "string" },
        opId: { type: "string" },
      },
    },
    _meta: { ui: { resourceUri: WORKBENCH_RESOURCE_URI, visibility: ["app"] } },
  },
  {
    name: WORKBENCH_APP_TOOL_NAMES.sceneFrame,
    description:
      "App-only: run an authoritative single-frame Remotion preview check (hash + RenderTree).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectId", "shotId", "frame"],
      properties: {
        projectId: { type: "string" },
        shotId: { type: "string" },
        frame: { type: "number" },
      },
    },
    _meta: { ui: { resourceUri: WORKBENCH_RESOURCE_URI, visibility: ["app"] } },
  },
  {
    name: WORKBENCH_APP_TOOL_NAMES.listLibrary,
    description:
      "App-only: list installed local Asset Library items and recent durable production runs.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectId"],
      properties: {
        projectId: { type: "string" },
        kind: { type: "string" },
        query: { type: "string" },
      },
    },
    _meta: { ui: { resourceUri: WORKBENCH_RESOURCE_URI, visibility: ["app"] } },
  },
  {
    name: WORKBENCH_APP_TOOL_NAMES.installLibraryItem,
    description:
      "App-only: install an immutable versioned asset/recipe package (or sanitize & import external SVG markup into vcg.vector.scene) into the local Asset Library.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectId", "manifest"],
      properties: {
        projectId: { type: "string" },
        manifest: { type: "object" },
        payload: { type: "object" },
        svgMarkup: { type: "string" },
        sanitizeOptions: { type: "object" },
      },
    },
    _meta: { ui: { resourceUri: WORKBENCH_RESOURCE_URI, visibility: ["app"] } },
  },
  {
    name: WORKBENCH_APP_TOOL_NAMES.applyLibraryItem,
    description:
      "App-only: apply an installed Asset Library item pin (id@version@digest) to a shot in a CAS-guarded revision.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectId", "shotId", "pin", "expectedHead"],
      properties: {
        projectId: { type: "string" },
        shotId: { type: "string" },
        pin: { type: "string" },
        expectedHead: { type: "string" },
      },
    },
    _meta: { ui: { resourceUri: WORKBENCH_RESOURCE_URI, visibility: ["app"] } },
  },
  {
    name: WORKBENCH_APP_TOOL_NAMES.saveLibraryRecipe,
    description:
      "App-only: promote a shot or durable production run into a reusable Asset Library recipe (and register it in find_recipe).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectId", "shotId", "title"],
      properties: {
        projectId: { type: "string" },
        shotId: { type: "string" },
        runId: { type: "string" },
        id: { type: "string" },
        title: { type: "string" },
        description: { type: "string" },
        scope: { type: "string", enum: ["project", "workspace"] },
        tags: { type: "array", items: { type: "string" } },
      },
    },
    _meta: { ui: { resourceUri: WORKBENCH_RESOURCE_URI, visibility: ["app"] } },
  },
  {
    name: WORKBENCH_APP_TOOL_NAMES.generateMedia,
    description:
      "App-only: generate image, video, or music via StudioWright (Google Flow / Flow Music in your signed-in Chrome) and ingest directly into CAS.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectId", "kind", "prompt"],
      properties: {
        projectId: { type: "string" },
        kind: { type: "string", enum: ["image", "video", "audio"] },
        prompt: { type: "string" },
        model: { type: "string" },
        aspect: { type: "string", enum: ["16:9", "4:3", "1:1", "3:4", "9:16"] },
        size: { type: "string" },
        resolution: { type: "string", enum: ["360p", "720p"] },
        durationSec: { type: "number" },
        bpm: { type: "number" },
        length: { type: "string" },
        maxCredits: { type: "number" },
        dryRun: { type: "boolean" },
        license: { type: "string" },
        attribution: { type: "string" },
      },
    },
    _meta: { ui: { resourceUri: WORKBENCH_RESOURCE_URI, visibility: ["app"] } },
  },
  {
    name: WORKBENCH_APP_TOOL_NAMES.syncRemoteLibrary,
    description:
      "App-only: subscribe to and sync verified open-license vector assets from a remote GitHub Asset Library index.json (defaults to Beritwu/kinelume-assets) into LocalAssetLibrary and find_recipe.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["projectId"],
      properties: {
        projectId: { type: "string" },
        indexUrl: { type: "string" },
        category: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 500 },
      },
    },
    _meta: { ui: { resourceUri: WORKBENCH_RESOURCE_URI, visibility: ["app"] } },
  },
]);

export interface JsonRpcDispatcherDeps {
  readonly facade: AgentFacade;
  readonly contextForCall: (meta: SessionMeta | undefined) => TranslationContext;
  readonly serverInfo: JsonRpcServerInfo;
  readonly protocolVersion?: string;
  readonly reviewImages?: ReviewImageContentPort;
  readonly appOnly?: AppOnlyOperationRouter;
  /** Optional MCP App HTML resource producer (`ui://motion/workbench`, `ACR-MCP-APP-A4`). */
  readonly workbenchResource?: () => Promise<WorkbenchResourcePayload>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requestId(request: JsonRpcRequest): string | number | null {
  const id = request.id;
  if (typeof id === "string" || typeof id === "number") {
    return id;
  }
  return null;
}

function errorResponse(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  };
}

function readParams(request: JsonRpcRequest): Record<string, unknown> {
  return isObject(request.params) ? request.params : {};
}

function readSessionMeta(params: Record<string, unknown>): SessionMeta | undefined {
  const meta = params["_meta"];
  if (!isObject(meta)) {
    return undefined;
  }
  return {
    ...(typeof meta["projectId"] === "string" ? { projectId: meta["projectId"] } : {}),
    ...(typeof meta["headRevisionId"] === "string"
      ? { headRevisionId: meta["headRevisionId"] }
      : {}),
    ...(typeof meta["currentShotId"] === "string" ? { currentShotId: meta["currentShotId"] } : {}),
    ...(typeof meta["applicationToken"] === "string" && meta["applicationToken"].length > 0
      ? { applicationToken: meta["applicationToken"] }
      : {}),
  };
}

function clientDeclaresUiExtension(params: Record<string, unknown>): boolean {
  const caps = params["capabilities"];
  if (!isObject(caps)) {
    return false;
  }
  const ext = caps["extensions"];
  if (!isObject(ext)) {
    return false;
  }
  return MCP_UI_EXTENSION_ID in ext;
}

function toolCallResult(outcome: unknown, isError: boolean): unknown {
  return {
    content: [{ type: "text", text: JSON.stringify(outcome) }],
    ...(isError ? { isError: true } : {}),
  };
}

export function toolResultWithReviewImages(
  outcome: unknown,
  isError: boolean,
  reviewContent: McpImageToolResult | null,
): unknown {
  const base = toolCallResult(outcome, isError) as {
    readonly content: readonly McpContentBlock[];
    readonly isError?: true;
  };
  if (reviewContent === null) {
    return base;
  }
  return {
    content: [...base.content, ...reviewContent.content],
    ...(base.isError === true ? { isError: true } : {}),
  };
}

export class JsonRpcDispatcher {
  private readonly deps: JsonRpcDispatcherDeps;
  private shuttingDown = false;
  private uiExtensionNegotiated = false;

  constructor(deps: JsonRpcDispatcherDeps) {
    this.deps = deps;
  }

  get shutdownRequested(): boolean {
    return this.shuttingDown;
  }

  async dispatch(request: JsonRpcRequest): Promise<JsonRpcDispatchResult> {
    const id = requestId(request);
    const isNotification = request.id === undefined;
    const method = request.method;

    if (typeof method !== "string") {
      return isNotification
        ? null
        : errorResponse(id, JSON_RPC_ERROR_CODES.invalidRequest, "missing JSON-RPC method");
    }

    switch (method) {
      case "initialize": {
        const params = readParams(request);
        const wantsUi = clientDeclaresUiExtension(params);
        this.uiExtensionNegotiated = wantsUi;
        if (!wantsUi) {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: this.deps.protocolVersion ?? MCP_PROTOCOL_VERSION,
              capabilities: { tools: { listChanged: false } },
              serverInfo: { ...this.deps.serverInfo },
            },
          };
        }
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: this.deps.protocolVersion ?? MCP_PROTOCOL_VERSION,
            capabilities: {
              tools: { listChanged: false },
              ...(this.deps.workbenchResource !== undefined
                ? { resources: { listChanged: false } }
                : {}),
              extensions: {
                [MCP_UI_EXTENSION_ID]: { mimeTypes: [MCP_APP_HTML_MIME_TYPE] },
              },
            },
            serverInfo: { ...this.deps.serverInfo },
          },
        };
      }

      case "notifications/initialized":
        return null;

      case "ping":
        return { jsonrpc: "2.0", id, result: {} };

      case "tools/list": {
        const baseList = modelVisibleToolsListResponse();
        if (!this.uiExtensionNegotiated) {
          return { jsonrpc: "2.0", id, result: baseList };
        }
        const annotatedModelTools = baseList.tools.map((tool) =>
          UI_ANNOTATED_MODEL_TOOLS.has(tool.name)
            ? {
                ...tool,
                _meta: {
                  ui: {
                    resourceUri: WORKBENCH_RESOURCE_URI,
                    visibility: ["model", "app"] as const,
                  },
                },
              }
            : tool,
        );
        const appTools = this.deps.appOnly !== undefined ? APP_ONLY_TOOL_DESCRIPTORS : [];
        return {
          jsonrpc: "2.0",
          id,
          result: { tools: [...annotatedModelTools, ...appTools] },
        };
      }

      case "tools/call": {
        const params = readParams(request);
        const name = params["name"];
        if (typeof name !== "string" || name.length === 0) {
          return errorResponse(
            id,
            JSON_RPC_ERROR_CODES.invalidParams,
            "tools/call requires a tool name",
          );
        }
        // ACR-MCP-APP-A4 + ACR-SCENE-STUDIO-001 (ST-08): route app-only `ui_*` tool calls
        // ONLY when the SEP-1865 UI extension was negotiated on this session AND the call
        // is not tagged as model-origin. Standard model sessions cannot invoke `ui_*` tools.
        const mappedAppMethod = appToolNameToWorkbenchMethod(name);
        const rawMeta = isObject(params["_meta"]) ? params["_meta"] : undefined;
        const isModelOrigin = rawMeta?.["caller"] === "model" || rawMeta?.["origin"] === "model";
        if (
          mappedAppMethod !== undefined &&
          this.uiExtensionNegotiated &&
          !isModelOrigin &&
          this.deps.appOnly !== undefined &&
          this.deps.appOnly.handles(mappedAppMethod)
        ) {
          try {
            const appResult = await this.deps.appOnly.handle(
              mappedAppMethod,
              params["arguments"] ?? {},
            );
            return {
              jsonrpc: "2.0",
              id,
              result: toolCallResult(appResult, false),
            };
          } catch (error) {
            const code = (error as { code?: unknown }).code;
            return {
              jsonrpc: "2.0",
              id,
              result: toolCallResult(
                {
                  isError: true,
                  code: typeof code === "string" ? code : "operation-failed",
                  message: error instanceof Error ? error.message : String(error),
                },
                true,
              ),
            };
          }
        }

        const meta = readSessionMeta(params);
        const context = this.deps.contextForCall(meta);
        const outcome = await callTool(this.deps.facade, context, name, params["arguments"] ?? {});
        const imageContent =
          this.deps.reviewImages === undefined
            ? null
            : await this.deps.reviewImages.contentFor(outcome);
        return {
          jsonrpc: "2.0",
          id,
          result: toolResultWithReviewImages(outcome, outcome.isError, imageContent),
        };
      }

      case "resources/list": {
        if (this.deps.workbenchResource === undefined) {
          return errorResponse(
            id,
            JSON_RPC_ERROR_CODES.methodNotFound,
            `unknown method ${JSON.stringify(method)}`,
          );
        }
        return {
          jsonrpc: "2.0",
          id,
          result: {
            resources: [
              {
                uri: WORKBENCH_RESOURCE_URI,
                name: "Video Master Style & Shot Director",
                description:
                  "Interactive single-runtime Style Pack & Shot Director workbench (ui://motion/workbench)",
                mimeType: MCP_APP_HTML_MIME_TYPE,
              },
            ],
          },
        };
      }

      case "resources/read": {
        if (this.deps.workbenchResource === undefined) {
          return errorResponse(
            id,
            JSON_RPC_ERROR_CODES.methodNotFound,
            `unknown method ${JSON.stringify(method)}`,
          );
        }
        const params = readParams(request);
        const uri = params["uri"];
        if (uri !== WORKBENCH_RESOURCE_URI) {
          return errorResponse(
            id,
            JSON_RPC_ERROR_CODES.invalidParams,
            `unknown resource uri ${JSON.stringify(uri)}`,
          );
        }
        const payload = await this.deps.workbenchResource();
        return {
          jsonrpc: "2.0",
          id,
          result: {
            contents: [
              {
                uri: payload.uri,
                mimeType: payload.mimeType,
                text: payload.text,
                _meta: {
                  ui: {
                    csp: {
                      resourceDomains: [],
                      connectDomains: [],
                    },
                  },
                  cspHeader: payload.csp,
                },
              },
            ],
          },
        };
      }

      case "shutdown":
        this.shuttingDown = true;
        return { jsonrpc: "2.0", id, result: null };

      default:
        if (this.deps.appOnly !== undefined && this.deps.appOnly.handles(method)) {
          const dispatchParams = readParams(request);
          const rawMeta = dispatchParams["_meta"];
          const metaObj =
            typeof rawMeta === "object" && rawMeta !== null && !Array.isArray(rawMeta)
              ? (rawMeta as Record<string, unknown>)
              : undefined;
          if (metaObj?.["caller"] === "model" || metaObj?.["origin"] === "model") {
            return errorResponse(
              id,
              APP_ONLY_ERROR_CODE,
              "app-only method cannot be invoked by model",
              { code: "app-only-forbidden" },
            );
          }
          try {
            const result = await this.deps.appOnly.handle(method, dispatchParams);
            return { jsonrpc: "2.0", id, result };
          } catch (error) {
            const code = (error as { code?: unknown }).code;
            return errorResponse(
              id,
              APP_ONLY_ERROR_CODE,
              error instanceof Error ? error.message : String(error),
              { code: typeof code === "string" ? code : "operation-failed" },
            );
          }
        }
        return isNotification
          ? null
          : errorResponse(
              id,
              JSON_RPC_ERROR_CODES.methodNotFound,
              `unknown method ${JSON.stringify(method)}`,
            );
    }
  }

  async handleRaw(raw: string): Promise<JsonRpcDispatchResult> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      return errorResponse(
        null,
        JSON_RPC_ERROR_CODES.parseError,
        `invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!isObject(parsed)) {
      return errorResponse(
        null,
        JSON_RPC_ERROR_CODES.invalidRequest,
        "JSON-RPC message must be an object",
      );
    }
    return this.dispatch(parsed as JsonRpcRequest);
  }
}

export function createJsonRpcDispatcher(deps: JsonRpcDispatcherDeps): JsonRpcDispatcher {
  return new JsonRpcDispatcher(deps);
}
