# Reproduce the Kinelume introduction

This example uses Kinelume's production `native-chrome-cdp` renderer. `Scene.tsx`
is a real React composition, clocked by Kinelume's frame provider. The same
composition produces the film, website host document, hero clips and README
stills. FFmpeg encodes the captured frames; it does not recreate their imagery.

## Inputs and environment

Run commands from the repository root after installing the pinned workspace
dependencies with `pnpm install --frozen-lockfile`. Use Node 22–24 and a working
Chrome executable, plus FFmpeg and FFprobe with the `libx264` encoder. The CLI
registers the repository's existing TypeScript source loader automatically.

```sh
export MOTION_CHROME_BIN=/absolute/path/to/chrome
"$MOTION_CHROME_BIN" --version
ffmpeg -version
ffprobe -version
node examples/kinelume-intro/render.mjs --help
```

`project.json` is the editable production brief and frame map. It supplies
`width`, `height`, `fps`, `durationInFrames` and `seed`, either at the top level or
under `config` for the framing fields. The production composition is 1920 × 1080,
30 fps, 3600 frames (120 seconds). `Scene.tsx` receives `{project, variant}` as
props and reads the current frame through Kinelume's `useCurrentFrame()` hook.
Its animations must depend on that frame, the project data and the explicit
seed, rather than `Date.now()`, unseeded random values or browser wall-clock CSS
animations.

## Review the actual frames first

```sh
node examples/kinelume-intro/render.mjs --still=150 --name=poster
node examples/kinelume-intro/render.mjs --frames=90,450,900,1500,2100,3300 --name=storyboard
node examples/kinelume-intro/render.mjs --range=0:600 --name=opening-proof
```

The `--frames` command captures sparse frames through the production native
engine in one session and creates a PNG contact sheet from those captures. A
contact sheet demonstrates the selected frames only; it is not proof that every
frame of a film has been reviewed. The 20-second opening proof contains all 600
native frames from the selected range.

## Render the film and related assets

```sh
# Full 120-second film, without an audio master.
node examples/kinelume-intro/render.mjs

# Full film with this example's original full-length audio master.
python3 examples/kinelume-intro/audio/generate_score.py
node examples/kinelume-intro/render.mjs --audio=examples/kinelume-intro/output/score.wav

# Website hero: frames are taken from the same composition, with their original timing.
node examples/kinelume-intro/render.mjs --range=0:450 --name=kinelume-hero

# Same composition in the native self-contained browser host.
node examples/kinelume-intro/render.mjs --bundle --name=kinelume-player

# Optional design variants. Scene.tsx defines which variant values have a visual effect.
node examples/kinelume-intro/render.mjs --variant=slate --range=900:1200 --name=variant-preview

# Portrait is a real render config, so the scene must explicitly lay itself out for it.
node examples/kinelume-intro/render.mjs --aspect=9:16 --range=1800:2100 --name=portrait-preview
```

The CLI does not crop a landscape MP4 to manufacture a portrait composition.
`--aspect` supplies different dimensions to the native frame context. Inspect
the resulting design before presenting it as a supported layout. Likewise,
`--variant` is only an input prop, not a claim that an arbitrary variant exists.

Use `--width=1280 --height=720` for a smaller proof. It renders the composition
at those dimensions, rather than scaling an existing film. Use `--props=path.json`
to merge explicit additional props into the composition's input data.

`--range=start:end` always uses global project frames, with an exclusive end.
The output file begins at zero seconds, while the composition sees its original
frame numbers. With `--audio`, the CLI trims the full-project audio master to
the same range, pads silence if needed and writes AAC audio. No audio is claimed
when the file was rendered without an audio source.

## Outputs and browser playback

Generated files stay in the ignored `output/` directory unless `--out` is given.
The standard film is `output/kinelume-intro.mp4`, alongside its JSON production
manifest and optional SRT/VTT subtitles. Stills live in a named `*-stills/`
directory. Film output is H.264, `yuv420p`, with MP4 fast-start metadata.

`--bundle` writes a self-contained HTML document using the same Kinelume host
bundler and same composition. It exposes the production host interface:

```js
window.__VM_SEEK_FRAME__(frame, seed);
await window.__VM_READINESS__();
```

A website can mount that document in an iframe and drive integer frames for
interactive playback. It should pause outside the viewport and honor reduced
motion. This host export is a composition preview, not a claim that the entire
Kinelume authoring workbench runs in the website.

For subtitles, add `subtitles` to `project.json` with entries of the form
`{ "startFrame": 0, "endFrame": 90, "text": "..." }`. `startSec` / `endSec` are
also supported. The CLI exports UTF-8 SRT and WebVTT, clips cues to a requested
range and rebases them to that clip. It does not burn a second layer of text
over a scene that already contains designed typography.

## What the production checks prove

The CLI renders in 180-frame chunks by default. Each chunk goes through the
repository's `encodeAndVerifyMp4` export function. That function performs a full
FFmpeg decode and FFprobe checks for the requested dimensions, exact frame count,
H.264 codec and duration before a chunk is accepted. The final concatenated MP4
is decoded again and checked for exact frame count, dimensions, frame rate,
pixel format and duration. A requested audio track must be present as AAC.

The JSON manifest records:

- The source revision, every bundled input's SHA-256, the project file and lockfile.
- Chrome, Node, FFmpeg and FFprobe versions; output dimensions, frame rate and seed.
- The requested global frame range and every rendered PNG's native content hash.
- Each verified MP4 chunk's hash and stream facts, and the final file's hash and facts.
- The command and elapsed production time, which describe this run rather than a benchmark.

These checks prove media completeness and provenance. Aesthetic review, copy
review and claims about user-facing capability still require inspection of the
actual frames and the corresponding source. The manifest deliberately does not
mark visual quality as automatically approved.

Matching chunks can resume after interruption. Reuse requires an identical
render identity and a matching chunk file hash. The identity includes the
bundled scene sources, project, props, frame config, seed, tool versions and
lockfile, so changing an input invalidates the chunk cache. Use `--no-resume`
for a new capture of every frame. Retain PNG sequences with `--keep-frames`;
otherwise they are deleted only after the chunk has encoded and verified. The
per-frame hashes remain in the manifest. `--chunk=300 --concurrency=4` can be
used on a larger machine; it changes resource use, not the scene timeline.

For bit-for-bit comparisons, pin the same browser, fonts, dependencies and host
environment. Frame-clock determinism does not imply identical Chrome rasterization
across different OS/font/browser versions. Keep actual release media and a compact
manifest together, and include source and license information when publishing.

## Production on GitHub Actions

The `Render Kinelume introduction` workflow runs on an Ubuntu 24.04 runner when
this example changes on `main`, or through `workflow_dispatch`. It uses Node 24,
the frozen pnpm lockfile and the Chrome version pinned by the repository. It
installs FFmpeg, Noto CJK and Liberation fonts, and NumPy 2.2.6 for the original
score. The score generator uses Python 3.12 in this workflow.

The workflow first rebuilds the real edit proof, captures the actual Workbench,
renders eight representative film frames and all declared variants in both
aspect ratios, then uploads `kinelume-intro-proof-<commit>`. That artifact is
available for visual review while the full film continues rendering. It includes
the source provenance and workbench capture records; a contact sheet alone is
not a successful full-film gate.

After all 3600 film frames and 450 hero frames pass the production encoding and
decode checks, `package-media.mjs` creates a six-second, 72-frame README GIF,
a JPEG from the real poster still, and a 120-second AAC score. It validates the
derived media, checks the original MP4 hashes against their manifests, and
requires the film and hero to share a source revision and render identity. The
second artifact, `kinelume-intro-media-<commit>`, contains the MP4s, shared media,
SRT/VTT, browser host and hash manifest. The workflow has read-only repository
permissions and never commits generated media or publishes a release itself.
