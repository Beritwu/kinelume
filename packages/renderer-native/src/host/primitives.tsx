// M1-02 — native React primitives for the production host.
//
// These three primitives are the only scene "host" APIs the production
// composition needs. They are implemented directly over React and the
// `@motion/renderer-native/frame-clock-context` frame clock, so the host has
// ZERO dependency on a third-party video framework:
//
//   - `AbsoluteFill` — a full-bleed flex container,
//   - `Freeze`       — a nested `FrameClockProvider` that pins the frame of its
//                      subtree (the native equivalent of a frozen time source),
//   - `Img`          — an image whose decode is awaited by the host readiness
//                      pass before screenshot capture,
//   - `NativeVideo`  — a seek-driven `<video>` whose `seeked` event the host
//                      readiness pass awaits (deterministic source frame).
import { createElement, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";

import {
  FrameClockProvider,
  useCurrentFrame,
  useFrameClock,
  useVideoConfig,
} from "../frame-clock-context.js";
import { registerReadinessHook } from "./readiness.js";

/** Props shared by the native primitives. */
export interface NativeFillProps {
  readonly style?: CSSProperties;
  readonly children?: ReactNode;
}

/** A full-bleed absolutely-positioned flex column (the host scene root). */
export function AbsoluteFill({ style, children }: NativeFillProps): ReactNode {
  return createElement(
    "div",
    {
      style: {
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        display: "flex",
        flexDirection: "column",
        ...style,
      },
    },
    children,
  );
}

/** Props for {@link Freeze}. */
export interface FreezeProps {
  /** The exact integer frame the subtree observes. */
  readonly frame: number;
  readonly children?: ReactNode;
}

/**
 * Pin every descendant to `frame` through a nested frame clock.
 *
 * Re-rendering the same frozen frame is a pure function of the outer clock's
 * seed and config, so a frozen subtree is byte-stable across seeks.
 */
export function Freeze({ frame, children }: FreezeProps): ReactNode {
  const clock = useFrameClock();
  const frozen = Math.max(0, Math.floor(frame));
  return createElement(
    FrameClockProvider,
    { config: clock.config, frame: frozen, seed: clock.seed },
    children,
  );
}

/** Props for {@link Img}. */
export interface ImgProps {
  readonly src: string;
  readonly alt?: string;
  readonly style?: CSSProperties;
}

/**
 * An image element. The host readiness pass (`__VM_READINESS__`) awaits every
 * `document.images` decode, so no extra hook is needed here; the explicit
 * `decoding="sync"` keeps the raster committed before the screenshot.
 */
export function Img({ src, alt, style }: ImgProps): ReactNode {
  return createElement("img", { src, alt: alt ?? "", decoding: "sync", style });
}

/** Props for {@link NativeVideo}. */
export interface NativeVideoProps {
  readonly src: string;
  readonly style?: CSSProperties;
}

interface SeekableVideo extends HTMLVideoElement {
  readyState: number;
  currentTime: number;
}

/**
 * A muted, seek-driven video whose displayed frame is the current frame clock.
 *
 * The readiness hook is registered once per source (the harness hook array is
 * append-only) and always seeks to the LATEST target time, so a long frame
 * sequence does not accumulate one hook per frame.
 */
export function NativeVideo({ src, style }: NativeVideoProps): ReactNode {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const element = useRef<SeekableVideo | null>(null);
  const targetTime = useRef(frame / fps);
  targetTime.current = frame / fps;

  useLayoutEffect(() => {
    const video = element.current;
    if (video === null) return;
    const seek = (): void => {
      const time = targetTime.current;
      if (!Number.isFinite(time)) return;
      if (Math.abs(video.currentTime - time) > 1e-3) {
        try {
          video.currentTime = time;
        } catch {
          // A not-yet-metadata video rejects the assignment; readiness retries.
        }
      }
    };
    seek();
    return registerReadinessHook(async () => {
      const current = element.current;
      if (current === null) return;
      if (current.readyState < 2) {
        await new Promise<void>((resolve) => {
          const done = (): void => {
            current.removeEventListener("loadeddata", done);
            current.removeEventListener("error", done);
            resolve();
          };
          current.addEventListener("loadeddata", done);
          current.addEventListener("error", done);
        });
      }
      seek();
      // A seek is in flight when `seeking` is already true (assigning
      // currentTime may complete before this hook runs), so check it alongside
      // the time gap. An `error` listener bounds the wait: a broken media
      // source settles readiness instead of hanging the capture forever.
      if (current.seeking || Math.abs(current.currentTime - targetTime.current) > 1e-3) {
        await new Promise<void>((resolve) => {
          const done = (): void => {
            current.removeEventListener("seeked", done);
            current.removeEventListener("error", done);
            resolve();
          };
          current.addEventListener("seeked", done);
          current.addEventListener("error", done);
        });
      }
    }, "native-video");
  }, [src]);

  return createElement("video", {
    ref: element,
    src,
    muted: true,
    playsInline: true,
    preload: "auto",
    style,
  });
}
