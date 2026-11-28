// FP52: canonical JSON for Scene bytes. Sorted object keys and normalized JSON
// numbers, so equal Scenes produce equal bytes and therefore one `sceneRef`.

export function canonicalizeSceneJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalizeSceneJson(entry)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalizeSceneJson(record[key])}`)
    .join(",")}}`;
}

export function sceneJsonByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}
