// FP25-caption-track �?the burn-in caption component
// (ACR-FACTORY-FP25-001 §6 item 5; node document §6).
//
// A frame-pure component inside the single FP09 Remotion host. It selects the
// active cue by FRAME ONLY (via `selectActiveCue`) and renders the cue text as a
// React STRING CHILD �?never `dangerouslySetInnerHTML` �?so the renderer escapes
// the dynamic text (I-6) and there is no raw-HTML injection path. Props are
// validated fail-closed before any frame is produced. It never replaces the
// sidecar: a burn-in is an addition to the declared captions, never a substitute.
import { createElement, type ReactNode } from "react";

import {
  selectActiveCue,
  validateCaptionBurnInProps,
  type CaptionBurnInProps,
  type FrameComponent,
  type FrameRenderContext,
} from "@motion/core/frame-component";

/** Stable component id (a flat token). */
export const CAPTION_BURN_IN_COMPONENT_ID = "caption.burn-in";
/** Component version (part of the AI-09 selection identity). */
export const CAPTION_BURN_IN_COMPONENT_VERSION = "1";

/**
 * Builds the burn-in caption component. `render` is a pure function of the
 * virtual-clock context: the cue shown depends only on `context.frame`.
 */
export function createCaptionBurnInComponent(): FrameComponent<CaptionBurnInProps> {
  return {
    id: CAPTION_BURN_IN_COMPONENT_ID,
    version: CAPTION_BURN_IN_COMPONENT_VERSION,
    readiness: () => ({ ready: true, pending: [] }),
    render(context: FrameRenderContext<CaptionBurnInProps>): ReactNode {
      const props = context.props;
      const validation = validateCaptionBurnInProps(props);
      if (!validation.valid) {
        const first = validation.issues[0];
        throw new Error(
          `${first?.code ?? "CAPTION_BURNIN_INVALID"}: ${first?.message ?? "invalid burn-in props"}`,
        );
      }
      const cue = selectActiveCue(props.cues, context.frame);
      const position = props.position ?? "bottom";
      const fontSize = props.fontSize ?? 28;
      const vertical = position === "top" ? { top: "6%" } : { bottom: "6%" };
      return createElement(
        "div",
        {
          style: {
            position: "absolute",
            left: 0,
            right: 0,
            display: "flex",
            justifyContent: "center",
            pointerEvents: "none",
            ...vertical,
          },
        },
        cue === null
          ? null
          : createElement(
              "div",
              {
                style: {
                  maxWidth: "80%",
                  padding: "0.4em 0.8em",
                  background: props.background ?? "rgba(0,0,0,0.72)",
                  color: props.color ?? "#ffffff",
                  fontFamily: "sans-serif",
                  fontSize: `${fontSize}px`,
                  textAlign: "center",
                  whiteSpace: "pre-wrap",
                },
              },
              // A React STRING CHILD: the renderer escapes it (I-6). No raw HTML.
              cue.text,
            ),
      );
    },
  };
}
