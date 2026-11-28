// N08-04-mcp-app-ui-view — the single MCP App UI View.
//
// The View is the ONE iframe the Host loads (`AI-03`). It owns:
//   - exactly ONE JSON-RPC connection (via `ConnectionScope`), shared by every
//     panel — no panel opens its own channel (`16` §4.2);
//   - exactly ONE shared state tree: the N08-03 U-layer container plus the U/S/P
//     router. Every interaction is classified by `classifyAction` and routed; only
//     a P-layer trigger reaches the Core Command path through the single connection.
//
// Interactions therefore go through the frozen V1 tool surface (N08-01-FIX-01),
// the thin translation boundary (N08-02) and the U/S/P state model (N08-03); the
// View builds no parallel channel and holds no Project truth. It renders from a
// read-only projection and re-fetches on (re)mount rather than trusting local
// persistence (`16` §5.1 R-S1; node §8).

import { type UiAction } from "../state/actions.js";
import { createRouter, type Router, type RouterOutcome, type UiMessage } from "../state/router.js";
import { type UiState } from "../state/u-state.js";
import {
  createConnectionScope,
  type JsonRpcConnection,
  type JsonRpcTransport,
} from "./connection.js";
import { buildViewDocument, type ViewDocument } from "./document.js";
import {
  EMPTY_VIEW_PROJECTION,
  PANEL_DESCRIPTORS,
  renderViewBody,
  type PanelDescriptor,
  type PanelRenderContext,
  type ViewProjection,
} from "./panels.js";

/** Inputs for {@link createMvpView}. */
export interface MvpViewOptions {
  /** The injected Host bridge (single connection transport). */
  readonly transport: JsonRpcTransport;
  /**
   * The frozen V1 tool names the View may call, supplied by the composition root
   * from N08-01's authoritative `TOOL_NAMES`. Keeps one source of truth.
   */
  readonly toolVocabulary: readonly string[];
  /** The per-response nonce for the single runtime script and the CSP. */
  readonly nonce: string;
  /** The Host origin allowed to frame the View; defaults to `'self'`. */
  readonly hostOrigin?: string;
  readonly title?: string;
  /** The initial read-only projection; defaults to empty. */
  readonly projection?: ViewProjection;
}

/** The mounted View. */
export interface MvpView {
  readonly panels: readonly PanelDescriptor[];
  readonly connection: JsonRpcConnection;
  readonly router: Router;
  /** Always 1: the View has a single JSON-RPC connection (`AI-03`). */
  readonly connectionCount: number;
  /** Always 0: panels are not independent nested apps (`AI-03`). */
  readonly nestedIframeCount: number;
  /** The identity of the ONE shared state tree. */
  readonly stateTreeId: string;
  dispatch(action: UiAction): Promise<RouterOutcome>;
  /** Replace the read-only projection (a Gateway `structuredContent` refresh). */
  setProjection(projection: ViewProjection): void;
  projection(): ViewProjection;
  /** Render the five panels into one fragment (shared state). */
  renderBody(): string;
  /** Assemble the single-iframe document with its complete CSP. */
  renderDocument(): ViewDocument;
  /** `ui/resource-teardown` equivalent: drop the U container and the projection. */
  teardown(): void;
}

/** The stable identity of the View's single shared state tree. */
export const VIEW_STATE_TREE_ID = "motion-app-view-state";

/**
 * Create the single UI View. The connection is opened exactly once here; every
 * panel dispatch reuses it through the N08-03 router.
 */
export function createMvpView(options: MvpViewOptions): MvpView {
  const scope = createConnectionScope(options.transport, {
    allowedTools: options.toolVocabulary,
  });
  const connection = scope.open();

  const router = createRouter({
    applyProject: (invocation) => connection.callTool(invocation.tool, invocation.input),
    sendMessage: (message: UiMessage) => connection.sendMessage(message.text),
    requestDisplayMode: (mode: string) => connection.requestDisplayMode(mode),
  });

  let projection: ViewProjection = options.projection ?? EMPTY_VIEW_PROJECTION;

  function renderContext(): PanelRenderContext {
    const uiState: UiState = router.snapshot().uiState;
    return { uiState, projection };
  }

  return {
    panels: PANEL_DESCRIPTORS,
    connection,
    router,
    get connectionCount(): number {
      return scope.count;
    },
    nestedIframeCount: 0,
    stateTreeId: VIEW_STATE_TREE_ID,

    dispatch(action: UiAction): Promise<RouterOutcome> {
      return router.dispatch(action);
    },

    setProjection(next: ViewProjection): void {
      projection = next;
    },

    projection(): ViewProjection {
      return projection;
    },

    renderBody(): string {
      return renderViewBody(renderContext());
    },

    renderDocument(): ViewDocument {
      return buildViewDocument(
        options.hostOrigin !== undefined
          ? {
              nonce: options.nonce,
              hostOrigin: options.hostOrigin,
              title: options.title ?? "Motion MCP App View",
              bodyHtml: renderViewBody(renderContext()),
            }
          : {
              nonce: options.nonce,
              title: options.title ?? "Motion MCP App View",
              bodyHtml: renderViewBody(renderContext()),
            },
      );
    },

    teardown(): void {
      router.discardUi();
      projection = EMPTY_VIEW_PROJECTION;
    },
  };
}
