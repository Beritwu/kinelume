// N08-01 group C — `find_recipe` (knowledge/recipe retrieval, L3).
//
// S3 (`ARCITECTURE.md` §6): Shot Recipe knowledge (157-card scale) is NEVER
// enumerated as a tool. It is reachable only through retrieval. This tool is one
// of exactly two L3 gateways; no concrete recipe name may become a tool name.

import type { ToolDescriptor } from "../contract.js";

export const findRecipeTool = {
  name: "find_recipe",
  description:
    "Search the Shot Recipe index by a free-text query and return matching recipe metadata (ids, names, categories, tags). Retrieval only; no recipe is enumerated as a tool.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["query"],
    properties: {
      query: { type: "string", minLength: 1 },
    },
  },
  _meta: { ui: { visibility: ["model", "app"] } },
} as const satisfies ToolDescriptor;
