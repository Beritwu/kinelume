# What does not exist (do not attempt)

> Loaded on demand. Part of the [Master Handbook](./README.md).

The frozen surface has exactly 9 tools. The model has no channel to any of the
following; a weak model must not try to reach them, invent them, or approximate
them through another tool.

| Do not attempt                                                                                                                                     | Why / invariant                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Arbitrary code** — `eval`, `exec`, `run_*`, `motion.execute`, `write_arbitrary_js`, `execute_blender_code`, any Manim script                     | I-1 (arbitrary-code channel absent by default); S4 (no un-typed free-payload entry point). No such tool exists.                                                       |
| **Raw paths** — supplying a filesystem path, a CAS path, a document path, or a shell command as a parameter                                        | I-2 (typed adapters only), I-3 (concentrated path policy). No tool accepts a path; `targetRef` is an opaque grammar, not a path.                                      |
| **Shell** — running a command, a filtergraph, or an FFmpeg invocation                                                                              | I-2, I-13. kinocut is the single FFmpeg call point; the model never builds a command.                                                                                 |
| **Network** — fetching a URL, calling an API, or reaching a provider directly                                                                      | I-7 (the render environment has no network); I-5 (loopback + auth). External calls go through the External Model Gateway (FP47), never from a tool.                   |
| **Direct provider calls** — invoking a generation/TTS/provider model from a tool                                                                   | Producer/provider access is a separately approved family-level typed surface, never a new top-level tool (FP01 tool-surface change procedure). None is exposed today. |
| **A separate `export` tool**                                                                                                                       | The `render` tool's `export` mode **is** the export stage (AI-13).                                                                                                    |
| **A second FFmpeg call site**                                                                                                                      | I-13. All media post-processing goes through kinocut.                                                                                                                 |
| **Renderer-named tools** — `render_remotion`, `render_canvas`, `ffmpeg_*`, …                                                                       | S2: no tool name contains a renderer name, action variant or recipe name. The renderer is only the optional `render.renderer` enum value.                             |
| **Recipe tools** — one tool per recipe                                                                                                             | S3: Shot Recipe knowledge is retrieval-only via `find_recipe`.                                                                                                        |
| **Withheld families** — `animate_transform`, `animate_text`, `animate_ui`, `animate_character`, `particle_field`, `apply_effect`, `compose_recipe` | These have no Runtime in V1 and are **withheld**, not exposed (ACR-002). Calling them yields `unknown-tool`.                                                          |

If a task seems to require one of these, the task is mis-specified: use the
typed tools and typed parameters instead, or stop and report.
