# CLOSURE-S3 — Four Complete Decodable MP4 Films & Final Acceptance Evidence

Generated: **2026-11-28T16:28:38.139Z**

## Repositories

| Repository | HEAD | State |
| --- | --- | --- |
| video-master-src | `ac7aa1258ced7f92e9e9c5990a35ca655bdf9af9` | dirty (15 CLOSURE-S3 files uncommitted for cross-audit) |
| video-master-assets | `f2632af28be772ec53422d3fe568db8aaac9927b` | available |

> The CLOSURE-S3 implementation is deliberately left uncommitted in the working tree; the exact HEAD above is the pre-CLOSURE-S3 baseline (`ac7aa12`), as required by the worker protocol.

## Toolchain

- Node: `v22.23.5`
- Chrome: `Google Chrome 147.0.7727.116` (/usr/bin/google-chrome)
- Blender: `Blender 4.2.9 LTS` (/home/ctyun/.local/bin/blender)
- FFmpeg: `ffmpeg`
- FFprobe: `ffprobe`

## Complete MP4 film delivery (A14)

| Film | MP4 SHA-256 | Bytes | Frames | FPS | Duration (s) | Audio | Decode `-xerror` | ffprobe |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| software-promo | `sha256:a1e7e76c5f2220ee308f11f3abb7d1a475172469ee24f048cecc06bdd036bc7f` | 28068 | 8 | 12 | 0.667 | aac | PASS | PASS |
| tech-tutorial | `sha256:486b918c4fff15bdd36f2110aeff5d94d4a0e39316b8f5bc0ff0e99772732f90` | 32416 | 8 | 12 | 0.667 | aac | PASS | PASS |
| childrens-storybook | `sha256:2a641415e403b688fddf98d578916b8fbc76b8c32993aa2f2b7d33abcdb3f0b8` | 25884 | 8 | 12 | 0.667 | aac | PASS | PASS |
| continuous-story | `sha256:98558b2cf8c573254db1d5ccbbcddcc06ede68ba7a7e61b389122920d06dbd51` | 19018 | 8 | 12 | 0.667 | aac | PASS | PASS |

### Per-film evidence bundle

Every film is persisted under `docs/evidence/runtime-asset-separation/m8-closure/films/<film-id>/` 
with `output.mp4`, `contact-sheet.png`, `keyframe-start.png`, `keyframe-end.png`, 
`ffprobe.json`, `timeline.json`, `manifest.json`, and `render-log.json`. 
Each MP4 is content-addressed into `docs/evidence/runtime-asset-separation/m8-closure/cas/sha256/`.

| Film | Evidence directory | Required files | SHA-256 match | Decode | ffprobe facts |
| --- | --- | --- | --- | --- | --- |
| software-promo | `docs/evidence/runtime-asset-separation/m8-closure/films/software-promo` | 8/8 | PASS | PASS | PASS |
| tech-tutorial | `docs/evidence/runtime-asset-separation/m8-closure/films/tech-tutorial` | 8/8 | PASS | PASS | PASS |
| childrens-storybook | `docs/evidence/runtime-asset-separation/m8-closure/films/childrens-storybook` | 8/8 | PASS | PASS | PASS |
| continuous-story | `docs/evidence/runtime-asset-separation/m8-closure/films/continuous-story` | 8/8 | PASS | PASS | PASS |

## Rendered PNG SHA-256 evidence

| Film | Genre | Renderer | Frame | Size | SHA-256 | Unique colors |
| --- | --- | --- | --- | --- | --- | --- |
| software-promo | software-promo | blender-cycles | 0 | 160x90 | `sha256:0912c72d0e84fa48ad8f4ce11c3aba20530be2ed1b98a6448afb3bbb3ce4b82e` | 1972 |
| software-promo | software-promo | native-chrome-cdp | 12 | 160x90 | `sha256:394cdaf34802340c655ca078cedc6f1f996743bb1a633b70386e81f154dd05b9` | 2937 |
| software-promo | software-promo | native-chrome-cdp | 12 | 90x160 | `sha256:07c41c903ed9d1d9feea6f64895a91403bf6712c2d30a9c0ed7d6018fed2b235` | 3056 |
| software-promo | software-promo | blender-cycles | 0 | 160x90 | `sha256:0912c72d0e84fa48ad8f4ce11c3aba20530be2ed1b98a6448afb3bbb3ce4b82e` | 1972 |
| software-promo | software-promo | blender-cycles | 1 | 160x90 | `sha256:37787531bbbbd238c76e272b1935bf6d777bc0111d0937a9d5687d7daee2d9a7` | 2004 |
| software-promo | software-promo | blender-cycles | 2 | 160x90 | `sha256:4a2ca93d3023a9ba89eacf5b360d65300f1ea8c14bd0c65c5efc1907182d3cb0` | 2083 |
| software-promo | software-promo | native-chrome-cdp | 3 | 160x90 | `sha256:03074f0bc0a15004173b184fdc4465d938fca12823a82129c318637b8c1f5f76` | 2842 |
| software-promo | software-promo | native-chrome-cdp | 4 | 160x90 | `sha256:14f333a6fda41d56c75faccdb89daf49c25e066f1a5cadda1d5fdba07107230c` | 2933 |
| software-promo | software-promo | native-chrome-cdp | 5 | 160x90 | `sha256:e431d87a0ea34d63abe6b23cc3023e13ae026bfaedd3ea939b2de0539ccd0541` | 2997 |
| software-promo | software-promo | native-chrome-cdp | 6 | 160x90 | `sha256:a203d87693638e8c4a97d30a00e074f1af112961afa01e903d2365e445f1b94e` | 2974 |
| software-promo | software-promo | native-chrome-cdp | 7 | 160x90 | `sha256:989ecdfe831acffcc7f98b58a8a9ac7143a43e5b6afdf7e13d2ad4dceebe874e` | 2973 |
| tech-tutorial | tech-tutorial | native-chrome-cdp | 13 | 240x136 | `sha256:b1e80817ea7db715bde946debcb69897b66d31479a9d47fd8ea7fd7a12484da5` | 5349 |
| tech-tutorial | tech-tutorial | native-chrome-cdp | 31 | 240x136 | `sha256:cb8e21cc7db6f6254452e7a1aef4a7a91b3b2a27b72bcad9710f19e52e2e0527` | 5774 |
| tech-tutorial | tech-tutorial | native-chrome-cdp | 0 | 240x136 | `sha256:6de073738068654cd972a2b5f90d09c4e4910502452bb52ff46feb7c96a35a82` | 4831 |
| tech-tutorial | tech-tutorial | native-chrome-cdp | 1 | 240x136 | `sha256:f9731f8b1b8b153de1ebc1b9da6b6e669dae2a5d87641ce80cb7633bd1b9cab9` | 5150 |
| tech-tutorial | tech-tutorial | native-chrome-cdp | 2 | 240x136 | `sha256:7032cae2bfd0851d59cc97be8dd83eeb57b337e008d98aae50c077e2c051069b` | 5229 |
| tech-tutorial | tech-tutorial | native-chrome-cdp | 3 | 240x136 | `sha256:f050f25cdc1c1e0a7030459fe2203f6aa826d726d0866b6a00df892807256063` | 5525 |
| tech-tutorial | tech-tutorial | native-chrome-cdp | 4 | 240x136 | `sha256:1be6cb4e9569dab9c631b823a82d76855a7d422239ddfd415e5677d4504d2012` | 5635 |
| tech-tutorial | tech-tutorial | native-chrome-cdp | 5 | 240x136 | `sha256:c876730ffb9c200b7222047b8b00ebebba46a62dfa1767da8c0bdfa0ec3384a5` | 5776 |
| tech-tutorial | tech-tutorial | native-chrome-cdp | 6 | 240x136 | `sha256:cefc0a8529a656adaa907aa37c91527768dd27155f25a227a8bdf081568e6d0d` | 5839 |
| tech-tutorial | tech-tutorial | native-chrome-cdp | 7 | 240x136 | `sha256:0c3e67b70c9a27f593e53f9d7cbe418fe18aaf5b335161ffeb2d12e782ae806b` | 5852 |
| childrens-storybook | childrens-storybook | blender-cycles | 0 | 160x90 | `sha256:6f8f5fdec8cd675b267627573bfa4a1e3a5a1271c707574bd949be93b755077f` | 2387 |
| childrens-storybook | childrens-storybook | native-chrome-cdp | 6 | 160x90 | `sha256:85ad1464f330565a71423624e8ff39d61374f59100591ecdc837085239d3ed6e` | 329 |
| childrens-storybook | childrens-storybook | native-chrome-cdp | 18 | 160x90 | `sha256:3800f63d82655d28a2d20c1d3a29bb73f2b0068387cb6a424451570b61c72124` | 329 |
| childrens-storybook | childrens-storybook | blender-cycles | 0 | 160x90 | `sha256:6f8f5fdec8cd675b267627573bfa4a1e3a5a1271c707574bd949be93b755077f` | 2387 |
| childrens-storybook | childrens-storybook | blender-cycles | 1 | 160x90 | `sha256:99a3006dc5dbc7990b681689f9ef146b46a44f598dcb106b385bd2ae1583165d` | 2349 |
| childrens-storybook | childrens-storybook | blender-cycles | 2 | 160x90 | `sha256:b6f739e6f5cacc868f099cbbde2cf1a7b6ce406e90fec7ea285558222125d4ce` | 2300 |
| childrens-storybook | childrens-storybook | native-chrome-cdp | 3 | 160x90 | `sha256:62f895c8e6895b4c83329123c59ae181b85bc26beed3b64027d30df9a8ee704b` | 313 |
| childrens-storybook | childrens-storybook | native-chrome-cdp | 4 | 160x90 | `sha256:69a29cd66a07bfe49a819f3c767328f8e5ba50e36a57973eab89b5db50c42683` | 320 |
| childrens-storybook | childrens-storybook | native-chrome-cdp | 5 | 160x90 | `sha256:abf06f133f783dae5a7c25cf82b1bdcddd46d3a68e76c96a4fad78b39c43bebe` | 326 |
| childrens-storybook | childrens-storybook | native-chrome-cdp | 6 | 160x90 | `sha256:85ad1464f330565a71423624e8ff39d61374f59100591ecdc837085239d3ed6e` | 329 |
| childrens-storybook | childrens-storybook | native-chrome-cdp | 7 | 160x90 | `sha256:27a078602384be04e059167ee7cebd2262cf71a2b01ea7631b828aa73b5dc353` | 328 |
| continuous-story | continuous-story | native-chrome-cdp | 6 | 160x90 | `sha256:310627a9296a2faae5e61bcf6e1db2660fa05b1751fb5ca1c0a016ed5adf4284` | 232 |
| continuous-story | continuous-story | native-chrome-cdp | 12 | 160x90 | `sha256:ad0be3f55683875f3ae69be57a93c3418abeaa6dbe0c33ecb0ddd8c1e873f3f4` | 225 |
| continuous-story | continuous-story | native-chrome-cdp | 0 | 160x90 | `sha256:93fe26324d98f3c67d9742d97cafaf891cadd159c14d48ca2a1e5161f0f9b08b` | 197 |
| continuous-story | continuous-story | native-chrome-cdp | 1 | 160x90 | `sha256:94afe0e5a57ed747d0f1eb32d39d943ae8d6030395062a57e68d7f092c5a5b4e` | 212 |
| continuous-story | continuous-story | native-chrome-cdp | 2 | 160x90 | `sha256:e94730c3fc0a30eb31bb1131daba8501213c197565d605da04dcfd564fe14300` | 224 |
| continuous-story | continuous-story | native-chrome-cdp | 3 | 160x90 | `sha256:05f61261bc4eec1118409d2a7eb7450c8a594bdeb81676088e18c852127e5e8b` | 224 |
| continuous-story | continuous-story | native-chrome-cdp | 4 | 160x90 | `sha256:6afc38f0de9dab58a107155302b6a0b8bec94c034912754c02571e9204605ce5` | 197 |
| continuous-story | continuous-story | native-chrome-cdp | 5 | 160x90 | `sha256:94afe0e5a57ed747d0f1eb32d39d943ae8d6030395062a57e68d7f092c5a5b4e` | 212 |
| continuous-story | continuous-story | native-chrome-cdp | 6 | 160x90 | `sha256:e94730c3fc0a30eb31bb1131daba8501213c197565d605da04dcfd564fe14300` | 224 |
| continuous-story | continuous-story | native-chrome-cdp | 7 | 160x90 | `sha256:05f61261bc4eec1118409d2a7eb7450c8a594bdeb81676088e18c852127e5e8b` | 224 |

## Cross-project reuse (RA-18 / CF-10)

- Promoted pin: `m8-film1-frosted-glass-promo@1.0.0@sha256:235406c2237efbc1c50c1a824650d126d9dd0984ff86bda7524338ba2be970fa`
- Proof verdict: **verified**
- Selector confidence (Project B): **1** (threshold 0.65)
- Film 1 source frame: `sha256:394cdaf34802340c655ca078cedc6f1f996743bb1a633b70386e81f154dd05b9`
- Project B rendered frame: `sha256:394cdaf34802340c655ca078cedc6f1f996743bb1a633b70386e81f154dd05b9`
- Byte-identical reuse: **true**

## Test runs

- Four-film MP4 acceptance: **pass** — `pnpm exec vitest run e2e/m8-four-films/four-films.integration.test.ts`
  - 7 tests passed in 64.29s
- Supporting RA/CF suites: **pass** — `pnpm exec vitest run packages/core/test/s1-descriptors-and-library-v2.test.ts packages/core/test/s2-instance-identity-and-materialize.test.ts packages/core/test/s3-persistent-install-and-proof.test.ts packages/core/test/s4-atomic-apply-and-model-entry.test.ts packages/core/test/s5-production-freeze-and-recovery.test.ts packages/core/test/s6-auto-extraction-and-reuse.test.ts packages/core/test/s7-style-packs-v2-and-offline-restore.test.ts packages/core/test/m2-production-lifecycle.test.ts packages/core/src/asset-compiler/asset-compiler.test.ts packages/core/src/style-algorithms/style-algorithms.test.ts packages/core/src/character/character.test.ts packages/core/src/library/cross-shot-recipe.test.ts packages/core/src/library/library-v2.test.ts packages/core/src/selector/selector.test.ts packages/core/src/shorthand-dsl/shorthand-dsl.test.ts packages/core/src/text-layout/text-layout.test.ts packages/core/src/tts/word-timing.test.ts packages/core/src/director-skills/director-skills.test.ts packages/export-ffmpeg/src/bgm-ducking.test.ts apps/mcp-server/src/gateway/translate/s4-model-library-entry.integration.test.ts apps/mcp-app/src/workbench/asset-library.test.ts apps/mcp-app/src/workbench/workbench.test.ts packages/renderer-native/src/vector-fidelity.integration.test.ts`
  - 221 tests passed in 28.06s

## RA-01 .. RA-26 ledger

| ID | Title | Status | Evidence suites (commit) | Notes |
| --- | --- | --- | --- | --- |
| RA-01 | Boundary & controlled code | **pass** | `packages/core/test/s1-descriptors-and-library-v2.test.ts` @ `325cb60` |  |
| RA-02 | Built-in/external same protocol, 16 StylePacks preserved | **pass** | `packages/core/test/s7-style-packs-v2-and-offline-restore.test.ts` @ `176e0fe`<br>`packages/core/src/style-algorithms/style-algorithms.test.ts` @ `f3ec007` |  |
| RA-03 | V2 types, fields & compatibility | **pass** | `packages/core/test/s1-descriptors-and-library-v2.test.ts` @ `325cb60`<br>`packages/core/src/library/library-v2.test.ts` @ `e3c15ec` |  |
| RA-04 | Multi-instance, namespace & random source | **pass** | `packages/core/test/s2-instance-identity-and-materialize.test.ts` @ `4262bd4` |  |
| RA-05 | Full orchestration & time/parameter rules | **pass** | `packages/core/test/s2-instance-identity-and-materialize.test.ts` @ `4262bd4`<br>`packages/core/src/shorthand-dsl/shorthand-dsl.test.ts` @ `ceecb12` |  |
| RA-06 | Core atomic apply & replay | **pass** | `packages/core/test/s4-atomic-apply-and-model-entry.test.ts` @ `9656dfa` |  |
| RA-07 | Source/lock in revision identity | **pass** | `packages/core/test/s4-atomic-apply-and-model-entry.test.ts` @ `9656dfa` |  |
| RA-08 | Normal model tools consume the pin | **pass** | `packages/core/test/s4-atomic-apply-and-model-entry.test.ts` @ `9656dfa`<br>`apps/mcp-server/src/gateway/translate/s4-model-library-entry.integration.test.ts` @ `9656dfa` |  |
| RA-09 | Scope, version & restart retrieval | **pass** | `packages/core/test/s3-persistent-install-and-proof.test.ts` @ `ae16576` |  |
| RA-10 | Remote index matches packages/dependencies | **pass** | `packages/core/test/s3-persistent-install-and-proof.test.ts` @ `ae16576` |  |
| RA-11 | Install atomicity & concurrent recovery | **pass** | `packages/core/test/s3-persistent-install-and-proof.test.ts` @ `ae16576` |  |
| RA-12 | Proof comes from real execution | **pass** | `packages/core/test/s3-persistent-install-and-proof.test.ts` @ `ae16576`<br>`e2e/m8-four-films/four-films.integration.test.ts` @ `e4ddc19` |  |
| RA-13 | Every formal entry creates a run first | **pass** | `packages/core/test/s5-production-freeze-and-recovery.test.ts` @ `e3254e1`<br>`packages/core/test/m2-production-lifecycle.test.ts` @ `fad6726` |  |
| RA-14 | Frozen plan matches actual dependencies | **pass** | `packages/core/test/s5-production-freeze-and-recovery.test.ts` @ `e3254e1`<br>`packages/core/test/m2-production-lifecycle.test.ts` @ `fad6726` |  |
| RA-15 | Idempotency, attempt isolation & stale workers | **pass** | `packages/core/test/s5-production-freeze-and-recovery.test.ts` @ `e3254e1`<br>`packages/core/test/m2-production-lifecycle.test.ts` @ `fad6726` |  |
| RA-16 | Required objects never skipped, GC preserves archives | **pass** | `packages/core/test/s5-production-freeze-and-recovery.test.ts` @ `e3254e1`<br>`packages/core/test/m2-production-lifecycle.test.ts` @ `fad6726` |  |
| RA-17 | Execution/archive separation & recovery | **pass** | `packages/core/test/s5-production-freeze-and-recovery.test.ts` @ `e3254e1`<br>`packages/core/test/m2-production-lifecycle.test.ts` @ `fad6726` |  |
| RA-18 | Auto candidates & real Project B reuse | **pass** | `packages/core/test/s6-auto-extraction-and-reuse.test.ts` @ `b722f4b`<br>`e2e/m8-four-films/four-films.integration.test.ts` @ `e4ddc19` |  |
| RA-19 | Offline & clean-environment recovery | **pass** | `packages/core/test/s7-style-packs-v2-and-offline-restore.test.ts` @ `176e0fe` |  |
| RA-20 | Original animation vs converted real fidelity (P1) | **pass** | `packages/renderer-native/src/vector-fidelity.integration.test.ts` @ `9777eb5` |  |
| RA-21 | Native art algorithms & two data variants (P2) | **pass** | `packages/core/src/style-algorithms/style-algorithms.test.ts` @ `f3ec007`<br>`e2e/m8-four-films/four-films.integration.test.ts` @ `e4ddc19` |  |
| RA-22 | Rig/action decoupling, second family & cross-shot recipe (P2) | **pass** | `packages/core/src/character/character.test.ts` @ `77ec536`<br>`packages/core/src/library/cross-shot-recipe.test.ts` @ `77ec536`<br>`e2e/m8-four-films/four-films.integration.test.ts` @ `e4ddc19` |  |
| RA-23 | V1/legacy compatibility & fallback | **pass** | `packages/core/test/s7-style-packs-v2-and-offline-restore.test.ts` @ `176e0fe` |  |
| RA-24 | UI state matches real facts | **pass** | `apps/mcp-app/src/workbench/asset-library.test.ts` @ `176e0fe`<br>`apps/mcp-app/src/workbench/workbench.test.ts` @ `176e0fe` |  |
| RA-25 | Resource limits, performance & real render gate | **pass** | `packages/core/test/s1-descriptors-and-library-v2.test.ts` @ `325cb60`<br>`e2e/m8-four-films/four-films.integration.test.ts` @ `e4ddc19` |  |
| RA-26 | No-change, failure samples & gap continuation | **pass** | `packages/core/test/s6-auto-extraction-and-reuse.test.ts` @ `b722f4b` |  |

## CF-01 .. CF-10 ledger

| ID | Title | Status | Evidence suites (commit) | Notes |
| --- | --- | --- | --- | --- |
| CF-01 | viewBox dimensions preserved | **pass** | `packages/core/src/asset-compiler/asset-compiler.test.ts` @ `9777eb5` |  |
| CF-02 | CSS custom properties resolved | **pass** | `packages/core/src/asset-compiler/asset-compiler.test.ts` @ `9777eb5` |  |
| CF-03 | every authored element compiled | **pass** | `packages/core/src/asset-compiler/asset-compiler.test.ts` @ `9777eb5` |  |
| CF-04 | defs (gradients/clipPath/mask/reusable) preserved | **pass** | `packages/core/src/asset-compiler/asset-compiler.test.ts` @ `9777eb5` |  |
| CF-05 | static transforms preserved | **pass** | `packages/core/src/asset-compiler/asset-compiler.test.ts` @ `9777eb5` |  |
| CF-06 | CSS keyframes compiled to deterministic tracks | **pass** | `packages/core/src/asset-compiler/asset-compiler.test.ts` @ `9777eb5` |  |
| CF-07 | timing (delay/direction/loop/easing) encoded | **pass** | `packages/core/src/asset-compiler/asset-compiler.test.ts` @ `9777eb5` |  |
| CF-08 | paint & stroke fidelity encoded | **pass** | `packages/core/src/asset-compiler/asset-compiler.test.ts` @ `9777eb5` |  |
| CF-09 | unsupported features surfaced (no silent substitution) | **pass** | `packages/core/src/asset-compiler/asset-compiler.test.ts` @ `9777eb5` |  |
| CF-10 | compiled scene passes closed-schema validation | **pass** | `packages/core/src/asset-compiler/asset-compiler.test.ts` @ `9777eb5` |  |

## Verdict

- Four complete decodable MP4 films: **pass** (4 films)
- Per-film MP4 evidence (SHA-256 + decode + ffprobe): **pass**
- Four-film real render: **pass**
- Cross-project reuse: **pass**
- RA statuses: {"pass":26,"fail":0,"not-run":0,"not-applicable":0}
- CF statuses: {"pass":10,"fail":0,"not-run":0,"not-applicable":0}
- Honest not-run cases: none

A case is `pass` only when the mapped suite actually ran and passed in this invocation. Every RA/CF case, including `RA-20` (real-Chrome vector fidelity), was executed live by this run; no case is silently upgraded to pass.

