# Kinelume — Make it yours

**A film about Kinelume, made with Kinelume.**

This is the source project behind the introduction on the website and repository homepage. It contains the actual composition, editable project data, an original score, real edit evidence, and the export recipe for every format.

中文：这支介绍片由 Kinelume 自己的原生渲染器制作。你可以打开工程、修改文案和视觉参数，再生成自己的版本。

## What is in the project?

| File                                    | Purpose                                                                                                                 |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `project.json`                          | Brand, palette, 120-second chapter plan and Chinese subtitles.                                                          |
| `Scene.tsx`                             | The native React composition. All motion is a deterministic function of the current frame.                              |
| `proof-edit.mjs`                        | Runs the real `applyOps` → `threeWayMerge` example and generates the production Workbench replay.                       |
| `proof/before.json`, `proof/after.json` | Actual MotionScene documents before and after the text edit. Both can be rendered with the production MotionScene host. |
| `proof/evidence.json`                   | Exact changes, preserved transforms and assertions from that merge.                                                     |
| `proof/PROVENANCE.md`                   | Where the UI, scene states and evidence come from.                                                                      |
| `audio/generate_score.py`               | Original 128 BPM electronic score; no stock recording or simulated narration.                                           |
| `render.mjs`                            | Uses the production native renderer and video export verifier.                                                          |
| `package-media.mjs`                     | Derives the website video, README GIF, comparison stills and media manifest.                                            |
| `RENDERING.md`                          | Detailed rendering options, requirements and verification.                                                              |

## Open it and make it yours

Use this folder **inside the full Kinelume checkout**; the composition imports the same production packages that power the application. It is not a separate video engine or a standalone template with copied rendering code.

```sh
git clone https://github.com/Beritwu/kinelume.git
cd kinelume
pnpm install --frozen-lockfile
```

Use Node 24, the repository's declared pnpm version, Chrome, FFmpeg/FFprobe, Python and NumPy. Install the Noto Sans CJK font for Chinese captions. Set `MOTION_CHROME_BIN` to your Chrome executable; see [RENDERING.md](RENDERING.md) and the [render workflow](../../.github/workflows/render-intro.yml) for the exact production environment.

Start by changing `brand`, `tagline`, `url` or `palette` in `project.json`. The poster variants use those values directly. Edit `Scene.tsx` to change the film's shot layout, kinetic typography and motion. The example includes eight 15-second chapters; modifying the film duration requires adjusting the composition's chapter timing as well as the project metadata.

Regenerate the real edit example and its Workbench image:

```sh
node --experimental-transform-types --import ./e2e/repair-path/register-ts-loader.mjs examples/kinelume-intro/proof-edit.mjs
node --experimental-transform-types --import ./e2e/repair-path/register-ts-loader.mjs examples/kinelume-intro/proof/capture-workbench.mjs
```

Render a quick still before a complete export:

```sh
node examples/kinelume-intro/render.mjs --still=120 --variant=poster
node examples/kinelume-intro/render.mjs --still=120 --variant=poster --aspect=9:16 --name=portrait
node examples/kinelume-intro/render.mjs --still=120 --variant=slate --name=slate
```

Generate the score and the complete film:

```sh
python examples/kinelume-intro/audio/generate_score.py
node examples/kinelume-intro/render.mjs --audio=examples/kinelume-intro/output/score.wav
node examples/kinelume-intro/render.mjs --range=0:450 --name=kinelume-hero
```

Exports go to `output/`, which is ignored by Git. The repository's **Render Kinelume introduction** workflow performs the same steps, uploads representative frames first, then the verified complete media package.

## What the edit demonstration proves

1. The base scene says **“Make it move.”**
2. Human-authored operations move the title from `[84,236]` to `[84,196]`, move the subtitle and reposition/rotate the accent shape.
3. An AI-authored patch changes only the title and subtitle text, using the original base as its reference.
4. The production three-way merge produces **“Make it yours.”** while retaining the human layout. Assertions compare every evaluated transform, not just the headline's position.

This is an executed example of a specific non-conflicting edit. It does not claim that every competing edit is conflict-free. The patch is included as data; the film does not pretend to record a live third-party model response. The Workbench view uses the production UI and controller with a clearly labeled local, read-only evidence host. Its older internal “Video Master” label is preserved in the capture.

The two JSON scenes can be opened and edited as MotionScene data. The full film's custom composition is edited in `Scene.tsx`; it is not being represented as an automatically imported Scene Studio timeline.

## One source, several outputs

| Output                | Configuration                                                                           |
| --------------------- | --------------------------------------------------------------------------------------- |
| Main introduction     | 1920 × 1080, 30 fps, 3,600 frames / 120 seconds, original stereo score.                 |
| Website hero          | Frames 0–449, 1920 × 1080, 15 seconds, silent.                                          |
| README loop           | First six seconds of the hero, 960 × 540, 12 fps.                                       |
| Editing comparison    | `edit-before` and `edit-after`, rendered from the real merge documents.                 |
| Horizontal / vertical | `poster` at 1920 × 1080 and 1080 × 1920. The vertical composition reflows its elements. |
| Style comparison      | The same `Poster` source with `slate` and `lime` palettes.                              |

The composition reuses Kinelume's frame clock, locked fonts, `MotionSceneHost`, `vcg.type.kinetic` and `vcg.vector.path-morph`. Export manifests record source hashes, tool versions, frame counts and media hashes. Complete videos are decoded and verified before packaging. Visual review remains a separate step.

## License

The original project code and procedural score generator are covered by the repository's [Apache License 2.0](../../LICENSE). Bundled third-party components and fonts retain their own licenses. Change the Kinelume name and links when reusing the project for another product.
