// FP18-mcp-app-workbench-ui — the assembled single-view Workbench.
//
// Authority: docs/construction/VM-FACTORY-001/FP18-mcp-app-workbench-ui.md §6/§9 and
// ACR-FACTORY-FP18-001 §6. The Workbench is the SAME single-iframe MCP App View
// (`createMvpView`, `AI-03`): it adds a read-only projection of Core status, shots,
// evidence and findings, and drives `getProjection`/`switchRevision`/`adjustParameter`
// over the View's ONE existing connection. It adds no second iframe, no second
// JSON-RPC channel and no model-visible tool; the View holds no authoritative state —
// the projection is a discardable snapshot replaced on every refresh (`AI-02`).

import { buildViewDocument, type ViewDocument } from "../view/document.js";
import {
  createMvpView,
  type MvpView,
  type MvpViewOptions,
} from "../view/view.js";
import type { UiAction } from "../state/actions.js";
import type { RouterOutcome } from "../state/router.js";
import {
  assertWorkbenchProjection,
  type WorkbenchProjection,
} from "./projection.js";
import { createProjectionRefresher, type WorkbenchChannel } from "./refresh.js";
import { renderWorkbenchProjection } from "./render.js";

/** Inputs for {@link createWorkbenchView}. */
export interface WorkbenchViewOptions extends Omit<MvpViewOptions, "projection"> {
  /** The initial read-only projection snapshot; omitted until the first refresh. */
  readonly projection?: WorkbenchProjection;
}

/** The mounted Workbench: the MVP View plus its read-only projection and refresher. */
export interface WorkbenchView {
  /** The underlying single-iframe MVP View (one connection, one shared state tree). */
  readonly view: MvpView;
  readonly channel: WorkbenchChannel;
  /** Always 1 (`AI-03`): the Workbench reuses the View's one connection. */
  readonly connectionCount: number;
  /** Always 0 (`AI-03`): the Workbench embeds no nested app. */
  readonly nestedIframeCount: number;
  dispatch(action: UiAction): Promise<RouterOutcome>;
  /** Replace the read-only projection snapshot (a refresh result). */
  setProjection(projection: WorkbenchProjection): void;
  projection(): WorkbenchProjection | undefined;
  /** Re-read Core and replace the snapshot (the read-only refresh protocol). */
  refresh(projectId: string): Promise<WorkbenchProjection>;
  /** Render the MVP panels plus the Workbench projection into one fragment. */
  renderBody(): string;
  /** Assemble the single-iframe document with its complete CSP (`I-6`). */
  renderDocument(): ViewDocument;
  /** Drop the U container and the projection snapshot (nothing authoritative survives). */
  teardown(): void;
}

const NO_PROJECTION_HTML =
  `<section class="motion-workbench-panel" data-workbench-panel="status">` +
  `<h2>Status</h2><p>Workbench projection not loaded.</p></section>`;

/**
 * Create the Workbench over one injected transport. The connection is opened exactly
 * once by the inner MVP View; the Workbench channel is a thin wrapper over that SAME
 * connection, so app-only operations and tool calls share one channel (`AI-03`).
 */
export function createWorkbenchView(options: WorkbenchViewOptions): WorkbenchView {
  // The Workbench's `projection` is a Workbench snapshot, NOT the MVP View's
  // `ViewProjection`; it is stripped before assembling the inner View (the MVP View
  // starts from its empty projection and the Workbench supplies its own fragment).
  const { projection: initialProjection, ...viewOptions } = options;
  const view = createMvpView(viewOptions);
  const channel: WorkbenchChannel = {
    request: (method, params) => view.connection.uiRequest(method, params),
  };
  const refresher = createProjectionRefresher(channel);

  let projection: WorkbenchProjection | undefined = initialProjection;
  if (projection !== undefined) {
    assertWorkbenchProjection(projection);
  }

  function renderBody(): string {
    const panels = view.renderBody();
    const workbench =
      projection === undefined ? NO_PROJECTION_HTML : renderWorkbenchProjection(projection);
    return `${panels}\n${workbench}`;
  }

  return {
    view,
    channel,
    get connectionCount(): number {
      return view.connectionCount;
    },
    get nestedIframeCount(): number {
      return view.nestedIframeCount;
    },

    dispatch(action: UiAction): Promise<RouterOutcome> {
      return view.dispatch(action);
    },

    setProjection(next: WorkbenchProjection): void {
      assertWorkbenchProjection(next);
      projection = next;
    },

    projection(): WorkbenchProjection | undefined {
      return projection;
    },

    async refresh(projectId: string): Promise<WorkbenchProjection> {
      const next = await refresher.refresh(projectId);
      projection = next;
      return next;
    },

    renderBody,

    renderDocument(): ViewDocument {
      return buildViewDocument(
        options.hostOrigin !== undefined
          ? {
              nonce: options.nonce,
              hostOrigin: options.hostOrigin,
              title: options.title ?? "Motion MCP App Workbench",
              bodyHtml: renderBody(),
            }
          : {
              nonce: options.nonce,
              title: options.title ?? "Motion MCP App Workbench",
              bodyHtml: renderBody(),
            },
      );
    },

    teardown(): void {
      view.teardown();
      projection = undefined;
    },
  };
}
