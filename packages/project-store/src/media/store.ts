// FP28-asset-schema-media-cas — Asset read model (ACR-FACTORY-FP28-001 §6.1/§6.6).
//
// Reads the extended Asset row (migration 014) back into an {@link AssetDescriptor}.
// A pre-FP28 row (registered by project creation, never ingested) has NULL in the
// new columns and reads back with `mediaType`/`sizeBytes`/`source` = null.
import type { ProjectStoreConnection } from "../connection.js";
import type { AssetDescriptor, AssetSource } from "./asset-schema.js";
import type { AssetKind } from "./kinds.js";

interface AssetRow {
  readonly id: string;
  readonly project_id: string;
  readonly kind: string;
  readonly meta_json: string | null;
  readonly source_type: string | null;
  readonly source_ref: string | null;
  readonly license: string | null;
  readonly attribution: string | null;
  readonly schema_hash: string | null;
  readonly media_type: string | null;
  readonly size_bytes: number | null;
  readonly created_at: string | null;
}

const SELECT_ASSET =
  "SELECT id, project_id, kind, meta_json, source_type, source_ref, license, attribution, " +
  "schema_hash, media_type, size_bytes, created_at FROM assets";

function parseMeta(metaJson: string | null): Record<string, unknown> | null {
  if (metaJson === null) return null;
  try {
    const parsed: unknown = JSON.parse(metaJson);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function rowToDescriptor(row: AssetRow): AssetDescriptor {
  const source: AssetSource | null =
    (row.source_type === "local-file" || row.source_type === "generated") && row.source_ref !== null
      ? { type: row.source_type, ref: row.source_ref }
      : null;
  return {
    id: row.id,
    projectId: row.project_id,
    kind: row.kind as AssetKind,
    mediaType: row.media_type,
    sizeBytes: row.size_bytes,
    source,
    license: row.license,
    attribution: row.attribution,
    schemaHash: row.schema_hash,
    meta: parseMeta(row.meta_json),
    createdAt: row.created_at,
  };
}

/**
 * Reads the Asset row for `ref` in `projectId`, or `null` when no such row
 * exists. The lookup is project-scoped, so an asset admitted for another project
 * is never visible here.
 */
export function readAsset(
  connection: ProjectStoreConnection,
  projectId: string,
  ref: string,
): AssetDescriptor | null {
  const row = connection.db
    .prepare(`${SELECT_ASSET} WHERE project_id = ? AND id = ?`)
    .get(projectId, ref) as unknown as AssetRow | undefined;
  return row === undefined ? null : rowToDescriptor(row);
}

export function listBrandAssets(
  connection: ProjectStoreConnection,
  projectId: string,
): AssetDescriptor[] {
  const rows = connection.db
    .prepare(
      `${SELECT_ASSET} WHERE project_id = ? AND kind IN ('brand','image','font') ORDER BY source_ref,id`,
    )
    .all(projectId) as unknown as AssetRow[];
  return rows.map(rowToDescriptor);
}
