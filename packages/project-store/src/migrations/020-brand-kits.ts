import type { Migration } from "./types.js";

export const migration020BrandKits: Migration = {
  version: 20,
  name: "020-brand-kits",
  sql: `
ALTER TABLE shots ADD COLUMN style_binding_json TEXT;
CREATE TABLE brand_kits (
  project_id TEXT NOT NULL REFERENCES projects(id),
  id TEXT NOT NULL,
  definition_json TEXT NOT NULL,
  PRIMARY KEY (project_id, id)
);
`,
};
