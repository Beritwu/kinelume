import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openProjectStore, runMigrations } from "@motion/project-store";
import { createGenerationService, type GenerationBrief } from "./jobs.js";

const usage =
  "pnpm generate:media <prepare|submit|refresh|status|recover> <data-dir> <project-id> <job-id> [approval-id | confirmed-fal-request-id]";
async function main() {
  const [command, directory, projectId, id, argument] = process.argv.slice(2);
  if (
    !command ||
    !directory ||
    !projectId ||
    !id ||
    !["prepare", "submit", "refresh", "status", "recover"].includes(command)
  )
    throw new Error(usage);
  const dataDir = resolve(directory);
  const connection = openProjectStore(join(dataDir, "motion-mcp.sqlite"));
  try {
    runMigrations(connection);
    const service = createGenerationService(
      connection,
      join(dataDir, "cas"),
      projectId,
      process.env["FAL_KEY"],
    );
    let result;
    switch (command) {
      case "prepare": {
        const brief = JSON.parse(readFileSync(0, "utf8")) as GenerationBrief;
        result = await service.prepare(id, brief);
        break;
      }
      case "submit":
        if (!argument) throw new Error("Submit requires an existing FP31 operator approval ID");
        result = await service.submit(id, argument);
        break;
      case "recover":
        if (!argument)
          throw new Error(
            "Recover requires the request ID verified by the operator in fal history",
          );
        result = await service.recover(id, argument);
        break;
      case "refresh":
        result = await service.refresh(id);
        break;
      default:
        result = service.status(id);
    }
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    if (
      result.state === "failed" ||
      result.state === "unknown" ||
      (command === "submit" && result.state === "ready")
    )
      process.exitCode = 1;
  } finally {
    connection.close();
  }
}
main().catch((error) => {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
  process.exitCode = 1;
});
