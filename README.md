![kinelume — Motion, by design.](./docs/assets/hero-banner.svg)

<div align="center">

### **kinelume · 映律** — _Motion, by design._

**English** · [简体中文](./README.zh-CN.md) · [Official Website (`kinelume.dev`)](https://kinelume.dev) · [V2 Asset Catalog](https://github.com/Beritwu/kinelume-assets) · [Desktop Releases (`.mcpb`)](https://github.com/Beritwu/kinelume/releases/latest)

[![Website](https://img.shields.io/badge/Website-kinelume.dev-18181b?style=flat-square)](https://kinelume.dev)
[![License](https://img.shields.io/badge/License-Apache--2.0-3f3f46?style=flat-square)](./LICENSE)
[![MCP Surface](https://img.shields.io/badge/MCP-9_Frozen_Tools_%2B_Workbench_UI-52525b?style=flat-square)](#mcp-client-setup)
[![Renderers](https://img.shields.io/badge/Renderers-Native_Chrome_CDP_%2B_Blender_4.2_LTS-71717a?style=flat-square)](#architecture)
[![Clean Core](<https://img.shields.io/badge/Commercial_Lock--In-Zero_(100%25_Self--Hosted)-18181b?style=flat-square>)](#why-kinelume)

- **Kine** — Kinetics, discrete frame time, and deterministic choreography.
- **Lume** — Light, optical shaders, PBR stages, and visual craft.
- **映律** — _Light in rhythm. Frontier visual craft distilled once, assembled deterministically at Flash-model cost._

</div>

---

## Real Engine Output (Zero Gacha · Pure `f(scene, frame, fps, seed)`)

|              Semantic Code Focus & Auto-Zoom               |                LCS Magic-Move Code Diff                |
| :--------------------------------------------------------: | :----------------------------------------------------: |
| ![Semantic Code Focus](./docs/assets/still-code-focus.png) | ![Magic-Move Diff](./docs/assets/still-magic-diff.png) |
|                **Deterministic CLI Replay**                |             **Procedural Brand Identity**              |
|  ![Terminal Replay](./docs/assets/still-terminal-cli.png)  |  ![Brand Intro](./docs/assets/still-brand-intro.png)   |

---

## Why kinelume?

AI video creation has been split between two broken extremes: **stochastic video generators** (photorealistic gacha, garbled text, zero layout editability) and **raw LLM-written code** (frontier models take minutes and dollars per clip; affordable models miscalculate coordinates, clip CJK text, and overwrite manual tweaks).

**kinelume** introduces a **decoupled, content-addressed V2 visual package architecture** for programmatic motion design and 3D stage production over the **Model Context Protocol (MCP)**:

| Dimension              | Generative Video (Sora / Veo / Kling) | Raw Code-Video (LLM → TSX / HTML)           | **kinelume (`kinelume.dev`)**                                                  |
| :--------------------- | :------------------------------------ | :------------------------------------------ | :----------------------------------------------------------------------------- |
| **Determinism**        | Stochastic gacha on every seed        | Fragile; drifts across model turns          | **Bit-exact `f(scene, frame, fps, seed)`**                                     |
| **Model Economics**    | High per-second GPU generation        | Requires expensive frontier models per edit | **Frontier models author V2 packs once; Flash models assemble**                |
| **Typography & Data**  | Hallucinated text & distorted charts  | Manual pixel math; frequent overflow        | **`@motion/core/text-layout` (CJK Kinsoku + Auto-Fit + Zero-Baseline Charts)** |
| **Human × AI Editing** | Re-prompt & pray                      | AI rewrite wipes manual layout edits        | **Bidirectional Scene Studio with 3-Way Field Merge & Guarded Undo**           |
| **Commercial License** | Proprietary API lock-in               | Often encumbered by 4+ employee licenses    | **100% Apache-2.0 Core · Zero third-party per-render royalties**               |

---

## Core Capabilities

### 1. Pure Self-Hosted Dual Rendering Engine

- **`@motion/renderer-native`**: Millisecond `esbuild` host bundling + React `FrameClockContext` + network-isolated Chrome CDP multi-window capture pool (2D, SVG, Canvas, WebGL2 shaders, Three.js hardware acceleration, and native `cel-anime` / `art-deco` / `ukiyo-e` procedural art algorithms).
- **`@motion/renderer-blender`**: Deterministic **Blender 4.2 LTS Cycles** bridge with `CinematicCameraRig` (rack focus, PBR studio lighting, RGBA transparent stage compositing).
- **`@motion/export-ffmpeg` (`Kinocut`)**: Exact rational-framerate assembly, `-12 dB` BGM sidechain auto-ducking, word-level caption burn-in + SRT sidecars, and decoded-frame verification.

### 2. Modular Content-Addressed V2 Package Ecosystem

- **Immutable Packages (`id@version@sha256`)**: Unified `LibraryPublicationEnvelopeV2` covering `style-pack`, `environment`, `recipe`, `component` (AST-verified pure-function Canvas/WebGL/Three.js nodes), `character` + `action` (multi-rig adult/child/animal sockets), `skill`, and `media`.
- **Zero-Config 3-Stage `SelectorPort`**: Built-in deterministic router out of the box — Stage 1 hard constraint filtering (aspect, frame budget, text-slot capacity, license) → Stage 2 CJK/Latin domain & negative-case recall → Stage 3 pluggable reranker (**local heuristic scorer included**, with optional **Jev** / BGE calibrated plugins). Unmatched queries emit a structured `AssetGapTicket` work order.
- **Automatic Cross-Project Reuse**: Verified production shots promote directly into your local or team CAS library with cryptographic frame-hash proof.

### 3. Affordable-Model Multiplier (`Shorthand Macro DSL` + `Director Skills`)

- **`Shorthand Macro DSL`**: Compresses verbose timeline ASTs by **65%–80%** (`spring.snappy`, `staggerFrames`, `@word:` speech-lead cues, and `16:9` ↔ `9:16` semantic regions).
- **6 Global Director Skills**: Enforces 3-second visual hooks, CJK/Latin character budgets, UI zoom rules (`>= 55%` proof width), speech-rate frame budgets, and post-render **Contact Sheet** self-critique.

### 4. Interactive MCP App Workbench (`ui://motion/workbench`)

- **Style & Shot Director**: Browse certified Style Packs, scrub frames, and tune typed V2 parameter slots (60fps live draft preview vs. CAS-guarded commit) directly inside Claude Desktop, VS Code, Cursor, or Antigravity.
- **Bidirectional Scene Studio**: Direct canvas manipulation (drag, resize, rotate, smart snap, Bezier/Spring dopesheet) backed by **3-Way AI Landing Merge** — subsequent AI `update_shot` calls update copy or colors without clobbering your manual stage positioning.

### 5. Headless Batch Render Queue (`apps/render-api`) & Governance

- **Production HTTP Render Queue & Worker Pool**: Submit multi-aspect V2 jobs (`"aspects": ["16:9", "9:16"]`) via REST on port `7331` with `Idempotency-Key` protection, attempt fencing, crash recovery, and HMAC webhooks.
- **Built-In Compliance**: Cryptographic asset license/attribution gates, external model spend caps, and automated delivery QA (frame rate, duration, black-frame, audio loudness, and photosensitivity checks).

---

## Architecture

```mermaid
flowchart LR
  subgraph Clients["MCP Hosts & Automation"]
    Chat["AI Agent (9 Frozen Tools)"]
    UI["MCP App (Director & Scene Studio)"]
    API["Headless HTTP Queue (:7331)"]
  end

  subgraph Core["kinelume Core (@motion/core · SQLite + CAS)"]
    Skills["Director Skills"]
    Router["SelectorPort (Built-in + Optional Jev)"]
    DSL["Shorthand DSL + CJK Text Layout"]
    Merge["3-Way Scene Merge & Journal"]
  end

  subgraph Lib["Decoupled V2 Ecosystem"]
    Assets["V2 Asset Catalog (Styles · Stages · Rigs · Code Nodes)"]
    Gen["Optional AIGC Media (Google Flow · fal.ai)"]
  end

  subgraph Plant["Deterministic Render & QA Plant"]
    Chrome["@motion/renderer-native (Chrome CDP + WebGL2)"]
    Blender["@motion/renderer-blender (Cycles 4.2 LTS)"]
    Kino["Kinocut Mux (-12dB Ducking + Captions)"]
    QA["Automated Delivery & Visual QA"]
  end

  Chat & UI & API --> Core
  Assets & Gen --> Core
  Skills & Router & DSL & Merge --> Chrome & Blender
  Chrome & Blender --> Kino --> QA
```

---

## Quick Start

### Path 1 (Recommended for Creators): All-in-One Desktop Bundle (`.mcpb`)

Zero manual media toolchain setup — Node.js, Chrome Headless, FFmpeg, and Kinocut are pre-bundled and checksum-verified:

1. Download `kinelume-<version>-windows-x64.mcpb` from [Releases](https://github.com/Beritwu/kinelume/releases/latest) and verify against `SHA256SUMS.txt`.
2. Import into any **MCPB-compatible desktop client**, or unzip and point any stdio MCP client to `runtime\node.exe`.

### Path 2 (For Contributors & Linux Servers): Build from Source

> [!NOTE]
> Running from source requires **Node.js `>= 22.12`**, **pnpm `11.5.3`**, **Chrome / Chromium**, **FFmpeg + Kinocut**, and _(optional, for 3D stages)_ **Blender 4.2 LTS**. On Ubuntu 22.04/24.04, `bash scripts/cloud/bootstrap-linux.sh` installs the full stack automatically.

```bash
git clone https://github.com/Beritwu/kinelume.git kinelume
cd kinelume

# Optional on Ubuntu 22.04/24.04: one-command full media toolchain bootstrap
# bash scripts/cloud/bootstrap-linux.sh

corepack enable
pnpm install --frozen-lockfile

# Diagnose local Chrome, Blender, FFmpeg & workspace health
pnpm run dev:doctor

# Smoke-test the 9-tool MCP stdio surface
pnpm run mcp:smoke
```

### MCP Client Setup

Add **kinelume** to `claude_desktop_config.json`, `.cursor/mcp.json`, or Antigravity MCP settings:

```json
{
  "mcpServers": {
    "kinelume": {
      "command": "node",
      "args": [
        "--experimental-transform-types",
        "--import",
        "/absolute/path/to/kinelume/e2e/repair-path/register-ts-loader.mjs",
        "/absolute/path/to/kinelume/apps/mcp-server/src/main.ts"
      ]
    }
  }
}
```

---

## Authoring with `ShotMacro` (`Shorthand Macro DSL`)

Models author compact, closed-schema `ShotMacro` payloads (`expandShotMacro`) instead of calculating brittle pixel coordinates:

```json
{
  "aspect": "16:9",
  "stylePack": "art-deco.emerald-metropolis",
  "narration": {
    "text": "部署耗时从三小时缩短到四十秒，全链路零人工干预。",
    "locale": "zh-CN",
    "paddingFrames": [6, 12]
  },
  "enter": { "preset": "rise-fade", "staggerFrames": 4, "durationFrames": 18 },
  "layers": [
    {
      "id": "stage-bg",
      "use": "library:blender.frosted-glass-showcase",
      "region": "full-stage",
      "slots": { "cameraPreset": "orbit", "transparentBackground": true }
    },
    {
      "id": "headline",
      "use": "library:recipe.kinetic-headline",
      "region": "left-45",
      "enter": "spring.snappy@word:部署",
      "slots": { "kicker": "KINELUME ENGINE", "title": "构建提速 270×" }
    },
    {
      "id": "metrics",
      "use": "vcg.chart.animated",
      "region": "right-55",
      "enter": "rise-fade@word:缩短",
      "slots": { "labels": ["Legacy", "kinelume"], "values": [180, 0.67], "unit": "min" }
    }
  ]
}
```

---

## Headless Batch Render API (`:7331`)

Submit single or multi-aspect (`16:9` + `9:16`) jobs over HTTP with built-in crash recovery and HMAC webhooks:

```bash
pnpm run render-api:start

curl -X POST http://127.0.0.1:7331/v1/jobs \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: launch-promo-001" \
  -d '{
    "aspects": ["16:9", "9:16"],
    "fps": 30,
    "durationInFrames": 120,
    "backend": "blender",
    "blender": {
      "packId": "blender.frosted-glass-showcase",
      "slots": { "transparentBackground": true }
    },
    "outputMode": "mp4"
  }'
```

---

## License

- **Core Engine**: **Apache License 2.0** — free for personal, open-source, and commercial enterprise deployment of any team size, with zero per-render royalties.
- **Brand**: **kinelume** / **映律** (_Motion, by design._) · [https://kinelume.dev](https://kinelume.dev)
