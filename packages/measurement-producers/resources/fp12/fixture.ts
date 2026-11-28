// FP12-measurement-producers — real-stack composition fixture.
//
// This file IS a composition the FP12 integration suite bundles and renders in
// real Chrome through the native CDP host. It renders ONE per-frame solid grey
// level taken from the `lummas` input prop, so the suite can manufacture
// deliberate black frames, adjacent-identical (duplicate) frames and a
// luminance flash through the real render path, then encode the frame sequence
// to a real MP4 through kinocut.
//
// It lives in `resources/` (outside the package `tsconfig` include) because it
// is bundled by the native esbuild host bundler, not compiled by `tsc`, and it
// imports only `react` + the native frame clock so it is self-contained when
// bundled.
import { useCurrentFrame } from "@motion/renderer-native/frame-clock-context";
import { createElement } from "react";

type FixtureProps = {
  readonly lummas?: readonly number[];
};

/** The deterministic grey-level scene the FP12 suite measures. */
export default function Fp12MeasurementFixture(props: FixtureProps): unknown {
  const frame = useCurrentFrame();
  const lummas = Array.isArray(props.lummas) ? props.lummas : [];
  const value = typeof lummas[frame] === "number" ? (lummas[frame] as number) : 0;
  return createElement("div", {
    style: {
      position: "absolute",
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: `rgb(${value},${value},${value})`,
    },
  });
}
