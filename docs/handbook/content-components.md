# Content components (FP37)

> Loaded on demand. Part of the [Master Handbook](./README.md). Source of truth:
> `packages/core/src/frame-component/content-components.ts`
> (`CONTENT_COMPONENT_PARAMETERS`, the fixed vocabularies and the caps).

Six typed, frame-pure content components cover the visual content classes lessons
need. **The model supplies parameters only; no component accepts code, HTML or a
filesystem path** (I-1, I-2). A component renders the same pixels for the same
frame number and parameters: it uses the host's virtual clock and seeded RNG and
signals readiness only when fonts/images are loaded.

Two rules apply to every component:

- **`assetsLoaded`** (boolean, optional, default `true`) is the readiness gate:
  pass `false` while a font/image is still loading; the component renders nothing
  until it is `true`.
- **`width` / `height`** are bounded output-plane dimensions (integers `1…4096`).
- A field that names a path or a URL where a CAS address is required is refused
  (`CONTENT_PARAM_PATH`); a script string smuggled into a token field is refused
  (`CONTENT_PARAM_SCRIPT`). An invalid parameter set is refused **before render**.

## `content.code`

Code display with typing, syntax highlight and an inline diff. `source` is
display text (escaped, never evaluated); `language` is a member of the fixed list.

```handbook-component
{
  "id": "content.code",
  "version": "1",
  "params": [
    { "name": "width", "kind": "number", "required": true, "minimum": 1, "maximum": 4096 },
    { "name": "height", "kind": "number", "required": true, "minimum": 1, "maximum": 4096 },
    { "name": "source", "kind": "text", "required": true, "maxLength": 8000 },
    { "name": "language", "kind": "enum", "required": true, "enumValues": ["python", "typescript", "javascript", "rust", "julia", "sql", "go", "java", "kotlin", "swift", "c", "cpp", "csharp", "ruby", "php", "scala", "r", "matlab", "lua", "haskell", "elixir", "dart", "zig", "bash", "powershell", "json", "yaml", "markdown", "diff", "text"] },
    { "name": "mode", "kind": "enum", "required": false, "default": "plain", "enumValues": ["plain", "typing", "diff", "morph"] },
    { "name": "lineRange", "kind": "structure", "required": false },
    { "name": "highlight", "kind": "structure", "required": false },
    { "name": "diff", "kind": "structure", "required": false },
    { "name": "steps", "kind": "structure", "required": false },
    { "name": "skin", "kind": "enum", "required": false, "default": "dark-2026", "enumValues": ["dark-2026", "apple-terminal-pro", "swiss-light", "neobrutalist", "archival-paper", "manim-board", "minimal"] },
    { "name": "title", "kind": "text", "required": false, "maxLength": 160 },
    { "name": "callout", "kind": "structure", "required": false },
    { "name": "autoFocusZoom", "kind": "boolean", "required": false, "default": false },
    { "name": "dimUnfocused", "kind": "boolean", "required": false, "default": true },
    { "name": "typingRate", "kind": "number", "required": false, "default": 2, "minimum": 0, "maximum": 200 },
    { "name": "fontSize", "kind": "number", "required": false, "default": 14, "minimum": 6, "maximum": 96 },
    { "name": "background", "kind": "string", "required": false },
    { "name": "assetsLoaded", "kind": "boolean", "required": false, "default": true }
  ]
}
```

- `lineRange` is `{ start, end }` (1-based, inclusive) within the source lines;
  `highlight` is up to 64 `{ startLine, endLine }` spans within the source;
  `diff` is up to 512 `{ kind: "context" | "add" | "remove", text }` lines.
- `typingRate` is characters revealed per frame in `typing` mode.

## `content.terminal`

Replays a **recorded** terminal evidence structure — a command, its exit code and
its output. It only **displays** recorded evidence and never executes anything
(I-1). A non-zero `exitCode` is shown on screen.

```handbook-component
{
  "id": "content.terminal",
  "version": "1",
  "params": [
    { "name": "width", "kind": "number", "required": true, "minimum": 1, "maximum": 4096 },
    { "name": "height", "kind": "number", "required": true, "minimum": 1, "maximum": 4096 },
    { "name": "entries", "kind": "structure", "required": true },
    { "name": "prompt", "kind": "string", "required": false, "default": "$" },
    { "name": "skin", "kind": "enum", "required": false, "default": "apple-terminal-pro", "enumValues": ["dark-2026", "apple-terminal-pro", "swiss-light", "neobrutalist", "archival-paper", "manim-board", "minimal"] },
    { "name": "title", "kind": "text", "required": false, "maxLength": 160 },
    { "name": "typingRate", "kind": "number", "required": false, "default": 4, "minimum": 0, "maximum": 200 },
    { "name": "fontSize", "kind": "number", "required": false, "default": 14, "minimum": 6, "maximum": 96 },
    { "name": "background", "kind": "string", "required": false },
    { "name": "assetsLoaded", "kind": "boolean", "required": false, "default": true }
  ]
}
```

- `entries` is up to 64 `{ command, output, exitCode }`: `command` is a token
  (≤ 2000 chars), `output` is display text (≤ 8000 chars and ≤ 2000 per line) and
  `exitCode` is an integer.

## `content.chart`

Renders typed series and an axis. `chartType` is a member of the fixed list.

```handbook-component
{
  "id": "content.chart",
  "version": "1",
  "params": [
    { "name": "width", "kind": "number", "required": true, "minimum": 1, "maximum": 4096 },
    { "name": "height", "kind": "number", "required": true, "minimum": 1, "maximum": 4096 },
    { "name": "chartType", "kind": "enum", "required": true, "enumValues": ["bar", "line", "pie"] },
    { "name": "series", "kind": "structure", "required": true },
    { "name": "axis", "kind": "structure", "required": true },
    { "name": "background", "kind": "string", "required": false },
    { "name": "assetsLoaded", "kind": "boolean", "required": false, "default": true }
  ]
}
```

- `series` is up to 8 `{ name, values, color? }` with up to 256 finite numbers per
  series; `axis` is `{ xLabel, yLabel, min?, max? }`.

## `content.architecture`

Renders typed nodes and edges as SVG on the existing SVG path (never by parsing
model-authored markup).

```handbook-component
{
  "id": "content.architecture",
  "version": "1",
  "params": [
    { "name": "width", "kind": "number", "required": true, "minimum": 1, "maximum": 4096 },
    { "name": "height", "kind": "number", "required": true, "minimum": 1, "maximum": 4096 },
    { "name": "nodes", "kind": "structure", "required": true },
    { "name": "edges", "kind": "structure", "required": true },
    { "name": "background", "kind": "string", "required": false },
    { "name": "assetsLoaded", "kind": "boolean", "required": false, "default": true }
  ]
}
```

- `nodes` is up to 64 `{ id, label, x, y, width, height }`; `edges` is up to 128
  `{ from, to, label? }` and every endpoint must reference a declared node id.

## `content.image`

Places a CAS asset referenced by content address. `assetHash` is a
`sha256:<hex>` CAS address — never a URL or path (I-7).

```handbook-component
{
  "id": "content.image",
  "version": "1",
  "params": [
    { "name": "width", "kind": "number", "required": true, "minimum": 1, "maximum": 4096 },
    { "name": "height", "kind": "number", "required": true, "minimum": 1, "maximum": 4096 },
    { "name": "assetHash", "kind": "cas-address", "required": true },
    { "name": "fit", "kind": "enum", "required": false, "default": "cover", "enumValues": ["cover", "contain", "fill"] },
    { "name": "crop", "kind": "structure", "required": false },
    { "name": "motion", "kind": "structure", "required": false },
    { "name": "durationInFrames", "kind": "number", "required": false, "minimum": 1, "maximum": 100000 },
    { "name": "background", "kind": "string", "required": false },
    { "name": "assetsLoaded", "kind": "boolean", "required": false, "default": true }
  ]
}
```

- `crop` is a normalized `{ x, y, width, height }` in `[0, 1]` (`x + width ≤ 1`);
  `motion` is `{ kind: "none" | "pan" | "kenburns", from?, to? }` with the
  normalized progress in `[0, 1]`.

## `content.css3d`

Applies bounded CSS 3D transforms to a content plane.

```handbook-component
{
  "id": "content.css3d",
  "version": "1",
  "params": [
    { "name": "width", "kind": "number", "required": true, "minimum": 1, "maximum": 4096 },
    { "name": "height", "kind": "number", "required": true, "minimum": 1, "maximum": 4096 },
    { "name": "plane", "kind": "structure", "required": true },
    { "name": "transforms", "kind": "structure", "required": true },
    { "name": "durationInFrames", "kind": "number", "required": false, "minimum": 1, "maximum": 100000 },
    { "name": "perspective", "kind": "number", "required": false, "default": 800, "minimum": 100, "maximum": 4000 },
    { "name": "background", "kind": "string", "required": false },
    { "name": "assetsLoaded", "kind": "boolean", "required": false, "default": true }
  ]
}
```

- `transforms` is up to 64 `{ rotateX?, rotateY?, rotateZ?, translateZ? }`:
  rotations bounded to `[-180, 180]` degrees, `translateZ` to `[-400, 400]`.
- `plane` is `{ text?, color?, background?, borderColor? }`; `plane.text` is
  display text (≤ 8000 chars).

## Caps (single source)

| Cap                        | Value    | Applies to                                |
| -------------------------- | -------- | ----------------------------------------- |
| Display text length        | 8000     | `source`, terminal `output`, `plane.text` |
| Single line length         | 2000     | terminal `command`                        |
| Terminal entries           | 64       | `content.terminal.entries`                |
| Chart series               | 8        | `content.chart.series`                    |
| Points per series          | 256      | a series' `values`                        |
| Architecture nodes / edges | 64 / 128 | `content.architecture.nodes` / `.edges`   |
| CSS 3D transforms          | 64       | `content.css3d.transforms`                |
| Plane dimension            | 4096     | `width` / `height`                        |

## Addressing a component from a shot (FP48)

A content layer is placed by writing a **typed capability invocation** into a
shot's `capability` array with `update_shot` — there is no separate tool and no
new document field (AI-04/AI-07). Each invocation is:

```json
{
  "capabilityId": "content.<name>",
  "version": "1",
  "params": { "...": "the typed props above" },
  "time": { "atFrame": 0, "durationInFrames": 90 }
}
```

- `capabilityId` must be one of the six ids above and `version` must be `"1"`.
- `time.atFrame` / `time.durationInFrames` bound the layer to a frame window
  inside the shot (a null `durationInFrames` runs to the end of the shot).
- Layers stack in **array order** (later invocations draw over earlier ones) at
  the top-left of the frame. A shot carries **at most 16** content layers and the
  serialized parameters are capped at 8 MiB.
- `update_shot` replaces the **whole** `capability` array, so include every
  invocation you want to keep on each call.
- `camera_move` and `transition` also work on a shot that carries content layers
  (and/or `narration.speak` segments): each such tool replaces only its own
  single-instance family invocation in place and carries every `content.*` /
  `narration.speak` invocation through unchanged (FP50-FIX-01). `update_shot` still
  replaces the whole array, so a later `update_shot` must carry the move /
  transition again to keep it.
- An invalid invocation (unknown id/language, oversize text, a path/URL where a
  CAS address is required, a version mismatch, a window outside the shot, a 17th
  layer) is refused **before** anything is written, with a typed JSON-pointer
  path error.
- A shot that carries a `content.*` invocation but is bound to a document other
  than the current host document is refused at render with
  `content-host-document-required` (it is never rendered with the layers
  silently ignored).

One `update_shot` example per component:

```json
{
  "shotId": "proj:shot-1",
  "patch": {
    "capability": [
      {
        "capabilityId": "content.code",
        "version": "1",
        "params": {
          "width": 640,
          "height": 360,
          "source": "def f():\n  return 1",
          "language": "python",
          "mode": "typing"
        },
        "time": { "atFrame": 0, "durationInFrames": 90 }
      }
    ]
  }
}
```

```json
{
  "shotId": "proj:shot-1",
  "patch": {
    "capability": [
      {
        "capabilityId": "content.terminal",
        "version": "1",
        "params": {
          "width": 640,
          "height": 360,
          "entries": [{ "command": "pytest -q", "output": "1 failed", "exitCode": 1 }]
        },
        "time": { "atFrame": 0, "durationInFrames": 90 }
      }
    ]
  }
}
```

```json
{
  "shotId": "proj:shot-1",
  "patch": {
    "capability": [
      {
        "capabilityId": "content.chart",
        "version": "1",
        "params": {
          "width": 640,
          "height": 360,
          "chartType": "bar",
          "series": [{ "name": "y", "values": [1, 3, 2] }],
          "axis": { "xLabel": "x", "yLabel": "y" }
        },
        "time": { "atFrame": 0, "durationInFrames": 90 }
      }
    ]
  }
}
```

```json
{
  "shotId": "proj:shot-1",
  "patch": {
    "capability": [
      {
        "capabilityId": "content.architecture",
        "version": "1",
        "params": {
          "width": 640,
          "height": 360,
          "nodes": [{ "id": "a", "label": "Client", "x": 20, "y": 20, "width": 120, "height": 48 }],
          "edges": []
        },
        "time": { "atFrame": 0, "durationInFrames": 90 }
      }
    ]
  }
}
```

```json
{
  "shotId": "proj:shot-1",
  "patch": {
    "capability": [
      {
        "capabilityId": "content.image",
        "version": "1",
        "params": { "width": 640, "height": 360, "assetHash": "sha256:<64 hex>", "fit": "cover" },
        "time": { "atFrame": 0, "durationInFrames": 90 }
      }
    ]
  }
}
```

```json
{
  "shotId": "proj:shot-1",
  "patch": {
    "capability": [
      {
        "capabilityId": "content.css3d",
        "version": "1",
        "params": {
          "width": 640,
          "height": 360,
          "plane": { "text": "3D" },
          "transforms": [{ "rotateY": 0 }, { "rotateY": 45 }]
        },
        "time": { "atFrame": 0, "durationInFrames": 90 }
      }
    ]
  }
}
```

## Refusal codes

An invalid parameter set is refused before render with one of the
`CONTENT_PARAM_*` issue codes; see
[errors.md §11](./errors.md#11-content-component-parameters-fp37).
