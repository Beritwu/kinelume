![kinelume — Create with AI. Keep it editable.](./docs/assets/hero-banner.svg)

<div align="center">

# kinelume · 映律

**Create with AI. Keep your video editable.**

English · [简体中文](./README.zh-CN.md)

[Website](https://kinelume.dev/) · [Download](https://github.com/Beritwu/kinelume/releases/latest) · [Getting started](./docs/getting-started.md) · [Asset library](https://github.com/Beritwu/kinelume-assets) · [Contributing](./CONTRIBUTING.md)

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-18181b?style=flat-square)](./LICENSE)
[![Desktop bundle: Windows x64](https://img.shields.io/badge/Desktop_bundle-Windows_x64-52525b?style=flat-square)](https://github.com/Beritwu/kinelume/releases/latest)
[![Interface: MCP](https://img.shields.io/badge/Interface-MCP-71717a?style=flat-square)](./docs/handbook/README.md)

</div>

Kinelume is an open-source video creation engine for AI workflows. Build scenes with reusable visuals, refine text and layout in an editable project, and render on your own hardware. It is designed for product demonstrations, tutorials, explainers, and illustrated stories.

## From an idea to an editable video

- **Work with your AI client.** Connect through MCP to create shots, adjust timing, move the camera, preview, and export.
- **Refine the details.** Use the visual workbench in a client that supports MCP Apps. Scene Studio provides layout editing, keyframes, and field-level merging of AI changes with manual edits.
- **Reuse your work.** Organize styles, scene environments, components, and skills as versioned assets for later projects.
- **Render locally.** Use Chrome / Chromium for browser graphics, Blender for 3D scenes, and the FFmpeg / Kinocut export pipeline for video and audio delivery.

The workflow is **create → preview → inspect → refine → export**. A compatible MCP client provides the AI conversation; Kinelume provides the project, editing, and rendering tools.

## See the output

Frames from the current example renders:

| Code focus                                                                         | Code transitions                                                                 |
| ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| ![Code walkthrough with a focused code block](./docs/assets/still-code-focus.png)  | ![Animated transition between code states](./docs/assets/still-magic-diff.png)   |
| **Terminal playback**                                                              | **Brand intro**                                                                  |
| ![Terminal output arranged in a video frame](./docs/assets/still-terminal-cli.png) | ![Typography and layout from a brand intro](./docs/assets/still-brand-intro.png) |

Watch the short feature demonstrations:

- [Code walkthrough and camera movement — 20 seconds](https://kinelume.dev/media/showcase-code-walkthrough.mp4)
- [Code changes and terminal playback — 8.67 seconds](https://kinelume.dev/media/showcase-deepseek-blind.mp4)
- [Explore the showcase on the website](https://kinelume.dev/#reels)

## Get started

### Windows desktop bundle

1. Download the Windows x64 `.mcpb` package and `SHA256SUMS.txt` from [Releases](https://github.com/Beritwu/kinelume/releases/latest).
2. Verify the download, then import it into a desktop client that supports MCPB bundles. Clients with a configurable stdio MCP connection can use the extracted package.
3. Follow the [Windows installation guide](./docs/getting-started.md#1-windows-bundle) to connect the tools and choose a persistent project directory.

The bundle includes Node.js, Chrome Headless, FFmpeg / FFprobe, and Kinocut. Blender is installed separately when you use the Blender renderer. The visual workbench also requires **MCP Apps** support in the host client.

### Run from source

Use **Node.js 24.x**, **pnpm 11.5.3**, and a local data directory. The project store requires Node's bundled **SQLite 3.51.3 or newer**; check the actual runtime before installation:

```bash
node -p "JSON.stringify({node: process.versions.node, sqlite: process.versions.sqlite})"

git clone https://github.com/Beritwu/kinelume.git
cd kinelume
corepack enable
pnpm install --frozen-lockfile
```

Configure the rendering tools using the [source setup guide](./docs/getting-started.md#2-run-from-source), then check the environment and MCP connection:

```bash
pnpm run dev:doctor
pnpm run mcp:smoke
```

The guide includes the MCP configuration, executable paths, media dependencies, and persistent storage settings. Source installations should set `MOTION_MCP_DATA_DIR` explicitly so projects are stored in a chosen local directory.

## Tools and workbench

| Task                       | MCP tools                                  |
| -------------------------- | ------------------------------------------ |
| Create and organize shots  | `create_shot`, `list_shots`, `update_shot` |
| Set timing and motion      | `set_time`, `camera_move`, `transition`    |
| Find reusable arrangements | `find_recipe`                              |
| Check, preview, and export | `validate`, `render`                       |

Tool names, parameter schemas, and examples are documented in the [MCP handbook](./docs/handbook/README.md). The [workflow guide](./docs/handbook/workflow.md) explains how preview and review images fit into the editing loop.

MCP tool access and MCP Apps UI support are separate client capabilities. A client can expose the tools without displaying the workbench; see [client setup](./docs/getting-started.md#3-connect-a-source-checkout-to-your-client).

## Assets and reuse

The public asset library is maintained in **[Beritwu/kinelume-assets](https://github.com/Beritwu/kinelume-assets)**. Each catalog entry carries its package ID, version, license, and verification status. Use those fields when choosing assets for a project; the catalog distinguishes package compilation from render verification.

The engine supports style packs, environments, recipes, components, character assets, skills, and media. The packages currently available are listed in the [public catalog](https://github.com/Beritwu/kinelume-assets/blob/main/catalog/v2-index.json).

For premium asset collections and hosted services, see the availability information on the [official website](https://kinelume.dev/#pricing).

## Explore the code

| Path                                                     | Responsibility                                               |
| -------------------------------------------------------- | ------------------------------------------------------------ |
| [apps/mcp-server](./apps/mcp-server)                     | MCP tools, project sessions, and production assembly         |
| [apps/mcp-app](./apps/mcp-app)                           | Visual workbench                                             |
| [apps/render-api](./apps/render-api)                     | HTTP render jobs and worker coordination                     |
| [packages/core](./packages/core)                         | Scene documents, editing, asset selection, and orchestration |
| [packages/project-store](./packages/project-store)       | SQLite project state and content-addressed storage           |
| [packages/renderer-native](./packages/renderer-native)   | Chrome / Chromium frame rendering                            |
| [packages/renderer-blender](./packages/renderer-blender) | Blender scene rendering                                      |
| [packages/export-ffmpeg](./packages/export-ffmpeg)       | Media export through Kinocut                                 |

For deeper integration, start with [Motion Scene](./docs/handbook/motion-scene.md), [content components](./docs/handbook/content-components.md), or the [ShotMacro source and tests](./packages/core/src/shorthand-dsl). These references describe the accepted data structures and operations.

## Documentation and contributions

- [Installation and client setup](./docs/getting-started.md)
- [MCP tools and workflow](./docs/handbook/README.md)
- [Error reference](./docs/handbook/errors.md)
- [Contribution guide](./CONTRIBUTING.md)
- [Report a bug or suggest an improvement](https://github.com/Beritwu/kinelume/issues)

Contributions can improve examples, documentation, assets, integrations, or the engine itself. For a rendering issue, include the project inputs, tool versions, and expected versus actual output so the result can be reproduced.

## License

The code in this repository is published under the **[Apache License 2.0](./LICENSE)**. See [NOTICE](./NOTICE) for project notices and external runtime information.

Third-party runtime tools, fonts, media, asset packages, and model services retain their own licenses and terms. Check the notices and package metadata for the components you use.
