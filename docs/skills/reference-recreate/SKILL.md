---
name: reference-recreate
description: Measure cuts in a local reference video, reconstruct an editable Video Master storyboard, and compare frames after rendering.
---

# Rebuild a reference video

Use a 1–60 fps constant-frame-rate local video and a new output directory. Run the host commands from the repository root with the same Node, Kinocut and Chrome installation used for project exports.

```sh
pnpm run reference:recreate rebuild reference.mp4 storyboard
```

Read `storyboard/reference.json`. The source digest identifies the input bytes. Each shot records a half-open source-frame span, the corresponding project-frame span, an editable shot ID and a representative PNG. Open the workspace by starting the existing server with `MOTION_MCP_DATA_DIR` pointing to the absolute storyboard directory. Its project ID appears in the report.

The initial draft recovers hard cuts and broad color regions as native editable shape layers. Distinct regions with stable color and size across the first, middle and last frames acquire editable position keyframes. Inspect the reference PNG and play the corresponding source interval before replacing coarse regions with text, charts, media and keyframes. Use the existing Studio or `update_shot` for changes. Match observed motion and transitions, transcribe visible text, and supply assets for photographic regions. Audio and soft transitions require editorial work. Keep source and project frame numbers separate for fractional source rates.

```sh
pnpm run reference:recreate render storyboard
pnpm run reference:recreate compare storyboard path/to/rendered.mp4 review
```

Use the `finalArtifact.path` from the export receipt as the rendered-video argument. Open each reference PNG beside its matching rendered PNG in `review`. The RGB error in `comparison.json` measures pixel differences at those moments. Review type legibility, cuts, movement and sound in playback before reporting fidelity.

The shot measurement and matched-frame review steps draw on [OpenMotion’s reference recreation workflow at revision 4698dc2](https://github.com/nexu-io/openmotion/blob/4698dc2/skills/openmotion-recreate/SKILL.md).

## Recorded example

The [reference clip](examples/two-shot/reference.mp4) has a moving red rectangle and cuts at frame 8 to a stationary blue rectangle. The [reconstruction](examples/two-shot/reconstruction.mp4) is 16 frames at 24 fps. Scene Studio stores the red rectangle's position at frames 0, 3 and 7 as `[0, 8]`, `[4, 8]` and `[8, 8]`. The [verification record](examples/two-shot/verification.json) includes the measured RGB differences and the filenames of both frame pairs.

Reproduce this example by setting `KINOCUT_E2E=1` and `REMOTION_E2E=1` and running `pnpm exec vitest run apps/mcp-server/test/integration/reference-recreate.real.test.ts`. Set `VIDEO_MASTER_REFERENCE_EVIDENCE_DIR` to retain the project, source clip, export receipt and pixel comparisons. Kinocut scene detection requires a full FFmpeg build with the null muxer's default encoder (`wrapped_avframe`).
