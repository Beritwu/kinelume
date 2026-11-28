import { createHash } from "node:crypto";
import type { ProjectStoreConnection } from "../connection.js";
import { canonicalizeOpenJson } from "../cas/canonical-json.js";
import { readAsset } from "./store.js";

export interface BrandKitDefinition {
  readonly name: string;
  readonly palette?: Readonly<
    Partial<Record<"background" | "surface" | "primary" | "secondary" | "accent" | "text", string>>
  >;
  readonly logoAssetHash?: string;
  readonly fontAssetHash?: string;
}

export interface ShotStyleBinding {
  readonly packId: string;
  readonly template?: "intro" | "outro";
  readonly brand?: BrandKitDefinition;
}

export interface StoredBrandKit {
  readonly id: string;
  readonly definition: BrandKitDefinition;
}

export function brandKitId(brand: BrandKitDefinition): string {
  return "brand-" + createHash("sha256").update(canonicalizeOpenJson(brand)).digest("hex");
}

/** Invoked inside the shot transaction. Versions are immutable and reusable across shots. */
export function registerBrandKit(
  connection: ProjectStoreConnection,
  projectId: string,
  brand: BrandKitDefinition,
): void {
  for (const [kind, hash] of [
    ["brand", brand.logoAssetHash],
    ["font", brand.fontAssetHash],
  ] as const) {
    if (hash === undefined) continue;
    const asset = readAsset(connection, projectId, hash);
    if (
      !asset ||
      !asset.mediaType ||
      (kind === "font" ? asset.kind !== "font" : !["image", "brand"].includes(asset.kind))
    ) {
      throw new Error(`Unknown project ${kind} asset: ${hash}`);
    }
  }
  const json = canonicalizeOpenJson(brand);
  const id = brandKitId(brand);
  connection.db
    .prepare(
      "INSERT INTO brand_kits (project_id,id,definition_json) VALUES (?,?,?) ON CONFLICT(project_id,id) DO NOTHING",
    )
    .run(projectId, id, json);
}

export function listBrandKits(
  connection: ProjectStoreConnection,
  projectId: string,
): StoredBrandKit[] {
  const rows = connection.db
    .prepare("SELECT id, definition_json FROM brand_kits WHERE project_id = ? ORDER BY rowid DESC")
    .all(projectId) as unknown as { id: string; definition_json: string }[];
  return rows.map((row) => ({
    id: row.id,
    definition: JSON.parse(row.definition_json) as BrandKitDefinition,
  }));
}
