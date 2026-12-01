<div align="center">

<a href="https://kinelume.dev/">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/hero-banner-dark.jpg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/hero-banner-light.jpg" />
    <img alt="kinelume · 映律 — Code the motion. Edit every frame." src="./docs/assets/hero-banner-dark.jpg" width="100%" />
  </picture>
</a>

# kinelume · 映律

**Motion, by design. — Code the motion. Edit every frame.**

English · [简体中文](./README.zh-CN.md)

[Website](https://kinelume.dev/) · [Live Showcase](https://kinelume.dev/#engines) · [Workbench](https://kinelume.dev/#workbench) · [Download](https://github.com/Beritwu/kinelume/releases/latest) · [Getting started](./docs/getting-started.md) · [Asset library](https://github.com/Beritwu/kinelume-assets) · [Contributing](./CONTRIBUTING.md)

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-18181b?style=flat-square)](./LICENSE)
[![Desktop bundle: Windows x64](https://img.shields.io/badge/Desktop_bundle-Windows_x64-3f3f46?style=flat-square)](https://github.com/Beritwu/kinelume/releases/latest)
[![Interface: MCP + MCP Apps](https://img.shields.io/badge/Interface-MCP_%2B_MCP_Apps-52525b?style=flat-square)](./docs/handbook/README.md)
[![Exports: 100% Watermark-Free](https://img.shields.io/badge/Exports-100%25_Watermark--Free-18181b?style=flat-square)](https://kinelume.dev/#pricing)

</div>

**Kinelume** is an open-source, deterministic video creation engine for AI workflows. Build scenes with code and versioned visual assets, collaborate through MCP to arrange shots and word-synced speech, fine-tune every track in an editable workbench, and export **100% watermark-free** on your own hardware.

| **4 Runtimes**                                           | **≥ 3× Efficiency**                                          | **3-Way Merge**                                           | **100% Watermark-Free**                                      |
| :------------------------------------------------------- | :----------------------------------------------------------- | :-------------------------------------------------------- | :----------------------------------------------------------- |
| 2D Layout · Optical Shaders · Realtime 3D · Path-Tracing | Author Mother-Packs once; assemble at scale with fast models | AI updates copy & speech while locking your manual layout | Commercial-ready exports across every open-core & cloud tier |

## Four Artistic Cinema Themes

Watch the live 21:9 deterministic showcase rendered directly on **[kinelume.dev](https://kinelume.dev/)** (click any frame to open that interactive scene on the website, or stream the raw 12.0s MP4):

| 01 · Celestial Vault (星环穹殿) — HDR 3D Observatory                                                                                                                                                                                          | 02 · Gouache Story (晴海手绘) — Hand-Painted Coast                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [![Celestial Vault: vaulted observatory dome, stained rose-window oculus, and engraved brass astrolabe rings](./docs/assets/theme-01-celestial-vault.jpg)](https://kinelume.dev/?scene=0)                                                     | [![Gouache Story: hand-painted seaside village, articulated soaring seagulls, and continuous day-to-dusk-to-night cycle](./docs/assets/theme-02-gouache-coast.jpg)](https://kinelume.dev/?scene=1)                                                  |
| Vaulted observatory dome, stained rose-window oculus, and 10 engraved brass astrolabe rings · [Play on website](https://kinelume.dev/?scene=0) · [Raw MP4](https://kinelume.dev/media/theme-01-celestial-vault.mp4)                           | Gouache coastal village, articulated coastal seagulls, and seamless single-take Day → Golden Hour → Starlit Night lighting · [Play on website](https://kinelume.dev/?scene=1) · [Raw MP4](https://kinelume.dev/media/theme-02-gouache-coast.mp4)    |
| **03 · Thousand Peaks (千峰流金) — Karst & Dragon**                                                                                                                                                                                           | **04 · Sunlit Atelier (晴窗光影) — Architectural PBR**                                                                                                                                                                                              |
| [![Thousand Peaks: jade temple eaves, crimson-gold dragon, maple karst spires, and twilight sky lanterns](./docs/assets/theme-03-thousand-peaks.jpg)](https://kinelume.dev/?scene=2)                                                          | [![Sunlit Atelier: board-formed concrete oceanfront library, walnut planar sea reflections, and crystal caustics](./docs/assets/theme-04-sunlit-atelier.jpg)](https://kinelume.dev/?scene=3)                                                        |
| Jade eaves & maple framing, 2,800+ alpha-tested foliage cards, sculpted crimson-gold dragon, and twilight sky lanterns · [Play on website](https://kinelume.dev/?scene=2) · [Raw MP4](https://kinelume.dev/media/theme-03-thousand-peaks.mp4) | Board-formed concrete oceanfront library, 640 books, warm brass sconces, planar mirror sea reflections, and crystal caustics · [Play on website](https://kinelume.dev/?scene=3) · [Raw MP4](https://kinelume.dev/media/theme-04-sunlit-atelier.mp4) |

### Lighting Transitions & Reproducible In-Repo Composition

|                                                   Gouache Golden Hour                                                    |                                                       Gouache Starlit Night & Lighthouse                                                        |                                                         Thousand Peaks Twilight Lanterns                                                          |
| :----------------------------------------------------------------------------------------------------------------------: | :---------------------------------------------------------------------------------------------------------------------------------------------: | :-----------------------------------------------------------------------------------------------------------------------------------------------: |
| [![Gouache coastal golden-hour sunset lighting](./docs/assets/theme-02-gouache-dusk.jpg)](https://kinelume.dev/?scene=1) | [![Gouache starlit night with sweeping lighthouse beam and fireflies](./docs/assets/theme-02-gouache-night.jpg)](https://kinelume.dev/?scene=1) | [![Thousand Peaks twilight Kongming sky lanterns and volumetric bloom](./docs/assets/theme-03-peaks-twilight.jpg)](https://kinelume.dev/?scene=2) |

- **Full reproducible 120s native composition in this repo:** inspect [`examples/kinelume-intro`](./examples/kinelume-intro/README.md) for the editable Scene source, real Workbench 3-way edit evidence, original procedural score, and rendering workflow.
- **Explore all showreels & live multi-track workbench:** [kinelume.dev/#engines](https://kinelume.dev/#engines) · [kinelume.dev/#workbench](https://kinelume.dev/#workbench).

## Four-Runtime Architecture & Co-Creation Loop

The production loop is **create → preview → inspect → refine → export**. Your MCP client drives the AI conversation; Kinelume owns the deterministic scene document, visual workbench, and local rendering engines.

- **01 · 2D Layout & Data Cinema** — CJK/Latin auto-fit typography, spring-choreographed motion, code transitions, and mathematically axis-locked charts rendered frame-exact via Chrome / Chromium CDP.
- **02 · Optical Shaders & Realtime 3D** — Procedural hand-painted & glass shaders, volumetric bloom, planar reflections, and `.glb` camera rigs.
- **03 · Path-Tracing (Blender 4.2)** — Physically based 3D lighting, rack focus, and transparent RGBA compositing on local hardware or managed cloud GPU.
- **04 · Synced Speech, Multi-Track Workbench & 3-Way Merge** — Word-level audio timing with automatic music ducking, plus **Scene Studio** (MCP Apps) with layout editing, keyframes, and **field-level 3-way merge** so AI script updates never overwrite your locked coordinates or colors.

## Get started

### Windows desktop bundle

1. Download the Windows x64 `.mcpb` package and `SHA256SUMS.txt` from [Releases](https://github.com/Beritwu/kinelume/releases/latest).
2. Verify the checksum, then import it into a desktop client that supports MCPB bundles (or extract it for any configurable stdio MCP client).
3. Follow the [Windows installation guide](./docs/getting-started.md#1-windows-bundle) to connect the tools and set a persistent project directory.

The bundle includes Node.js, Chrome Headless, FFmpeg / FFprobe, and Kinocut. Install Blender 4.2 LTS separately when rendering Blender scenes. The visual workbench requires **MCP Apps** support in the host client.

### Run from source

Use **Node.js 24.x**, **pnpm 11.5.3**, and a local data directory. The SQLite project store requires Node's bundled **SQLite 3.51.3 or newer**; verify your runtime before installing:

```bash
node -p "JSON.stringify({node: process.versions.node, sqlite: process.versions.sqlite})"

git clone https://github.com/Beritwu/kinelume.git
cd kinelume
corepack enable
pnpm install --frozen-lockfile
```

Configure the rendering tools using the [source setup guide](./docs/getting-started.md#2-run-from-source), then verify your local environment and MCP stdio handshake:

```bash
pnpm run dev:doctor
pnpm run mcp:smoke
```

Set `MOTION_MCP_DATA_DIR` explicitly in source installations so projects, previews, and exports persist in your chosen directory.

## Tools and workbench

| Task                       | MCP tools                                  |
| -------------------------- | ------------------------------------------ |
| Create and organize shots  | `create_shot`, `list_shots`, `update_shot` |
| Set timing and motion      | `set_time`, `camera_move`, `transition`    |
| Find reusable arrangements | `find_recipe`                              |
| Check, preview, and export | `validate`, `render`                       |

Tool schemas and examples live in the [MCP handbook](./docs/handbook/README.md). The [workflow guide](./docs/handbook/workflow.md) covers preview and contact-sheet review loops.

MCP tool access and MCP Apps UI support are separate host capabilities—a client can call all 9 tools even if it does not render the visual workbench. See [client setup](./docs/getting-started.md#3-connect-a-source-checkout-to-your-client).

## Mother-Packs, assets, and cloud tiers

- **Public V2 Asset Catalog:** maintained in **[Beritwu/kinelume-assets](https://github.com/Beritwu/kinelume-assets)** (`styles`, `environments`, `skills`, `recipes`, and multi-layer vector scenes), content-addressed by `id@version#sha256` with explicit license and render-verification metadata in [`catalog/v2-index.json`](https://github.com/Beritwu/kinelume-assets/blob/main/catalog/v2-index.json).
- **Commercial Mother-Packs & Cloud GPU:** open-core local rendering is free forever with **100% watermark-free** commercial export and BYOK support. Pro Mother-Packs, zero-setup managed speech, and Serverless GPU credit packs are available on **[kinelume.dev/#pricing](https://kinelume.dev/#pricing)** ([Mother-Pack ecosystem](https://kinelume.dev/#packs)).

## Explore the code

| Path                                                     | Responsibility                                                   |
| -------------------------------------------------------- | ---------------------------------------------------------------- |
| [apps/mcp-server](./apps/mcp-server)                     | MCP tools, project sessions, and production assembly             |
| [apps/mcp-app](./apps/mcp-app)                           | Scene Studio visual workbench (MCP Apps)                         |
| [apps/render-api](./apps/render-api)                     | HTTP render jobs and worker coordination                         |
| [packages/core](./packages/core)                         | Scene documents, 3-way merge, asset selection, and orchestration |
| [packages/project-store](./packages/project-store)       | SQLite project state and content-addressed storage               |
| [packages/renderer-native](./packages/renderer-native)   | Chrome / Chromium CDP frame-exact rendering                      |
| [packages/renderer-blender](./packages/renderer-blender) | Blender 4.2 Cycles / EEVEE scene rendering                       |
| [packages/export-ffmpeg](./packages/export-ffmpeg)       | Video & audio delivery through FFmpeg / Kinocut                  |
| [examples/kinelume-intro](./examples/kinelume-intro)     | Editable 120s native-rendered introduction film & edit proof     |

For deeper integration, see [Motion Scene](./docs/handbook/motion-scene.md), [content components](./docs/handbook/content-components.md), and the [ShotMacro DSL](./packages/core/src/shorthand-dsl).

## Documentation and contributions

- [Installation and client setup](./docs/getting-started.md)
- [MCP tools and workflow](./docs/handbook/README.md)
- [Error reference](./docs/handbook/errors.md)
- [Contribution guide](./CONTRIBUTING.md)
- [Report an issue or request a feature](https://github.com/Beritwu/kinelume/issues)

Contributions to examples, documentation, visual assets, client integrations, and core runtimes are welcome. When reporting a rendering issue, include project inputs, tool versions, and expected versus actual frames.

## License

The code in this repository is licensed under the **[Apache License 2.0](./LICENSE)**. See [NOTICE](./NOTICE) for project notices and external runtime disclosures.

Third-party runtime tools, fonts, media, asset packages, and model services retain their own licenses and terms.
