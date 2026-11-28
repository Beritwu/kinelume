import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { createMcpServerRuntime } from "../composition/root.js";
import { compareReference, rebuildReference } from "./reference-recreate.js";

const [action, first, second, third, ...extra] = process.argv.slice(2);

async function main() {
  if ((!action || action === "--help") && !first) {
    return {
      commands: [
        "rebuild <local-video> <new-project-dir>",
        "render <project-dir>",
        "compare <project-dir> <rendered-video> <new-review-dir>",
      ],
    };
  }
  if (action === "rebuild" && first && second && !third) return rebuildReference(first, second);
  if (action === "compare" && first && second && third && !extra.length)
    return compareReference(first, second, third);
  if (action === "render" && first && !second) {
    const dataDir = resolve(first);
    const report = JSON.parse(await readFile(join(dataDir, "reference.json"), "utf8")) as Awaited<
      ReturnType<typeof rebuildReference>
    >;
    const runtime = await createMcpServerRuntime({
      dataDir,
      projectId: report.projectId,
      projectComposition: report.composition,
    });
    try {
      const head = runtime.facade.readSessionHead({
        projectId: runtime.projectId,
        headRevisionId: "",
      });
      if (!head || !runtime.facade.exportProject) throw new Error("Project export is unavailable.");
      const output = await runtime.facade.exportProject({
        projectId: runtime.projectId,
        headRevisionId: head,
      });
      if (!output.ok) throw new Error(`Project export failed at ${output.stage}: ${output.reason}`);
      return output.receipt;
    } finally {
      await runtime.close();
    }
  }
  throw new Error(
    "Use rebuild <local-video> <new-project-dir>, render <project-dir>, or compare <project-dir> <rendered-video> <new-review-dir>.",
  );
}

try {
  process.stdout.write(JSON.stringify(await main(), null, 2) + "\n");
} catch (error) {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
  process.exitCode = 1;
}
