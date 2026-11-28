# @motion/protocol

Host of the **B' boundary-contract IR** (8 entities) and the JSON Schema single
source for the Core↔Worker / Gateway↔Core protocol.

> Scope status: the B' IR field-level schema is **filled in** — node
> `N02-01-boundary-ir-schema` has populated all 8 entity schemas verbatim from
> `docs/research/motion-mcp-arch-review/04-motion-ir-evaluation.md` §5. The package
> structure itself was bootstrapped by node `N01-04-protocol-package-bootstrap`
> (see `docs/construction/N01-foundation/N01-04-protocol-package-bootstrap.md`).
> See also `docs/construction/ARCHITECTURE.md` §4 (8 entities) and §9 (package topology).

## Directory structure

| Path | Purpose |
|---|---|
| `schema/<entity>.schema.json` | JSON Schema single source, one file per B' entity. Empty `properties` placeholders in N01-04; `N02-01` edits these exact paths to add fields. Do not rename or reorganize. |
| `src/index.ts` | Package public TypeScript aggregate / re-export point (the `.` export). |
| `src/generated/` | Build output for generated TypeScript types/validators derived from `schema/*.schema.json`. Never hand-written. |
| `src/codec/` | Reserved location for the future `Codec` binarization seam (ARCHITECTURE.md §1/§8, AI-05). v1 DEFER — no code. |

## Schema files (8 B' entities)

`project` · `asset` · `shot` · `renderer-binding` · `capability-invocation` ·
`easing` · `acceptance-ref` · `escape-hatch`

Naming convention: `<entity-lowercase-kebab>.schema.json` at `schema/`.

## Exports

- `@motion/protocol` — generated TypeScript types (via `src/index.ts`).
- `@motion/protocol/schema/<entity>` — raw JSON Schema file (e.g.
  `@motion/protocol/schema/project`). Consumers must use these export paths, not
  deep imports into package internals.

## Build

`pnpm --filter @motion/protocol build` is a **placeholder** in N01-04. The concrete
JSON-Schema-to-TypeScript generator (e.g. `json-schema-to-typescript`, an `ajv`
compiler, or another) is selected and recorded by `N02-01`, which also finalizes
`scripts.build`. This package declares **no dependency** on `@motion/core` or any
renderer package (ARCHITECTURE.md §9).
