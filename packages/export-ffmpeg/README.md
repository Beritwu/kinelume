# @motion/export-ffmpeg

**This package is the repository's single FFmpeg call point** (`ARCHITECTURE.md`
§3 invariant `I-13`). All audio/video post-processing, compositing, transcoding,
and QA probing must route through this package.

## Why this package exists

`ARCHITECTURE.md` §9 freezes the workspace package list and names
`packages/export-ffmpeg` as the **only approved exception**: it is not part of
the N01 skeleton and is introduced by `N05-04-ffmpeg-ondemand-export`. It obeys
the N01-06 ownership rules (public `exports`, `workspace:*` internal deps, no
deep imports).

FFmpeg itself is never invoked here. This package is a **typed client for the
external kinocut service** (Apache-2.0, PyPI `kinocut`, CLI `kino`), integrated
as an on-demand one-shot local subprocess — not forked. kinocut owns every
FFmpeg argv and filtergraph; its centralized protections (no `shell=True`,
filtergraph escaping, path-traversal defense, resource limits) are the single
source of FFmpeg safety.

## Usage

```ts
import { exportViaKinocut } from "@motion/export-ffmpeg";

const result = await exportViaKinocut(
  {
    timeline: { tracks: [{ type: "video", clips: [{ source: "/abs/in.mp4" }] }] },
    outputSpec: { outputPath: "/abs/out.mp4", format: "mp4", quality: "high" },
  },
  { allowedRoots: ["/abs"] },
);
```

`result` carries everything `N05-05` needs for a provenance receipt: the input
timeline hash, the kinocut invocation summary (structured argv, detected
version), a content-addressed output reference, resource usage, frame evidence,
and unified diagnostics.

## Artifact validation (exit success ≠ valid artifact)

An exit code of `0` is not treated as proof of a valid export. Before returning,
`exportViaKinocut` requires the response to explicitly report `success: true`
with a supported container format that matches the request and the output path,
rejects a zero-byte file, and then validates the **real container** by probing
the artifact with kinocut's read-only `info` (ffprobe-backed) through the same
transport. A missing/failing probe, an unreadable probe payload, or a probed
container that disagrees with the declared format fails closed
(`OUTPUT_EMPTY` / `OUTPUT_INVALID`). The probe is still kinocut, never a direct
`ffprobe` invocation, so `I-13` holds.

## Hard rules for every other package

- **Do not** `spawn`/`exec` `ffmpeg` or `ffprobe`, and **do not** build an
  FFmpeg command line or filtergraph string anywhere else in the repo. If a
  package needs post-processing, call `exportViaKinocut` from this package.
- If kinocut cannot satisfy a requirement, raise an ACR (`CONSTRUCTION_RULES.md`
  §6) — do not add a second FFmpeg call site or re-implement kinocut's escaping.
- Import only from the package root, `@motion/export-ffmpeg` (no deep imports).

The repository-level test `test/sole-call-point.test.ts` enforces these rules by
scanning every other workspace package.

## Resource quota (I-4)

Every call enforces a wall-clock timeout, stdout/stderr byte ceilings, and
complete process-tree cleanup on breach, in addition to kinocut's own limits
(client-side double defense).

## Pinned integration

`PINNED_KINOCUT_VERSION` records the kinocut version this client was proven
against (`kinocut==1.16.0`). Override the executable with the `KINOCUT_BIN`
environment variable.
