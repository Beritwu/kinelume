import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import {
  DIRECTOR_OPERATION_METHODS,
  WorkbenchOperationError,
  assertNoViewSuppliedTruth,
} from "@motion/mcp-app";
import {
  computeContentHash,
  ingestAsset,
  readAsset,
  type ProjectStoreConnection,
} from "@motion/project-store";
import { isUnknownLicense } from "@motion/verifier";

const contentTypes: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".wav": "audio/wav",
};

export function importLocalAsset(
  connection: ProjectStoreConnection,
  projectId: string,
  casRoot: string | undefined,
  method:
    | typeof DIRECTOR_OPERATION_METHODS.importBrandAsset
    | typeof DIRECTOR_OPERATION_METHODS.importClipAsset,
  input: unknown,
) {
  assertNoViewSuppliedTruth(method, input);
  const { role, name, license, bytes } = input;
  const forClip = method === DIRECTOR_OPERATION_METHODS.importClipAsset;
  const maxBytes = (forClip ? 32 : 8) * 1024 * 1024;
  if (
    input.projectId !== projectId ||
    !casRoot ||
    (forClip
      ? role !== "image" && role !== "video" && role !== "audio"
      : role !== "logo" && role !== "font") ||
    typeof name !== "string" ||
    !name.trim() ||
    name.length > 128 ||
    /[\\/:*?"<>|]/.test(name) ||
    Array.from(name).some((character) => character.charCodeAt(0) < 32) ||
    typeof license !== "string" ||
    isUnknownLicense(license) ||
    license.length > 256 ||
    typeof bytes !== "string" ||
    bytes.length > Math.ceil(maxBytes / 3) * 4
  ) {
    throw new WorkbenchOperationError(
      "invalid-request",
      `Choose a supported file up to ${maxBytes / 1024 / 1024} MiB and declare its license`,
    );
  }
  const mime = contentTypes[extname(name).toLowerCase()];
  if (
    role !== "logo" &&
    role !== "font" &&
    role !== "image" &&
    role !== "audio" &&
    role !== "video"
  )
    throw new WorkbenchOperationError("invalid-request", "Unsupported asset role");
  const kind = role === "logo" ? "brand" : role;
  if (!mime || !mime.startsWith((role === "logo" ? "image" : role) + "/"))
    throw new WorkbenchOperationError("invalid-request", "Unsupported asset format");
  const decoded = Buffer.from(bytes, "base64");
  if (!decoded.length || decoded.length > maxBytes || decoded.toString("base64") !== bytes)
    throw new WorkbenchOperationError("invalid-request", "Invalid asset bytes");
  const existing = readAsset(connection, projectId, computeContentHash(decoded));
  if (
    existing &&
    existing.mediaType === mime &&
    !isUnknownLicense(existing.license) &&
    (existing.kind === kind ||
      (mime.startsWith("image/") && ["image", "brand"].includes(existing.kind)))
  ) {
    return { id: existing.id, label: existing.source?.ref ?? name, role };
  }
  const dir = mkdtempSync(join(tmpdir(), "vm-import-"));
  try {
    // Keep the original display name as metadata. Only a server-chosen basename is written.
    const file = join(dir, "upload" + extname(name).toLowerCase());
    writeFileSync(file, decoded, { flag: "wx" });
    const asset = ingestAsset(
      connection,
      casRoot,
      {
        projectId,
        source: file,
        declaredKind: kind,
        declaredMimeType: mime,
        license,
        meta: { displayName: name },
      },
      { allowedSourceRoots: [dir], maxBytes },
    );
    return { id: asset.ref, label: name, role };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
