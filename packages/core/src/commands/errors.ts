// N02-06 Project Command API — command error taxonomy.
//
// Node document §6.3/§9 ("校验失败契约"): a command that rejects invalid input
// must leave no partial write and must throw an error that carries enough
// information to locate the offending field path. Every command error therefore
// names the command and (for validation failures) the N02-01 schema violation
// paths, rather than throwing a bare `Error`.

/**
 * The four frozen command names of node §6, plus the additive extensions
 * declared by later ACR-driven nodes. N02-06 §9 anticipates that later nodes
 * needing new commands must declare them as an extension of this set; the
 * extension nodes are listed after the frozen four so the original contract
 * stays legible.
 *
 * - `commitRevisionIfHead` / `setProjectHeadIfHead` — ACR-001 / N02-EXT-01.
 * - `listShots` / `removeShot` — ACR-002 / CORE-AGENT-FACADE-01 (the read query
 *   and delete primitive the V1 tool surface needs).
 */
export type ProjectCommandName =
  | "createProject"
  | "createShot"
  | "updateShot"
  | "commitRevision"
  | "commitRevisionIfHead"
  | "setProjectHeadIfHead"
  | "listShots"
  | "removeShot";

/** Base class for every error raised by the Project Command API. */
export class ProjectCommandError extends Error {
  public readonly command: ProjectCommandName;
  public readonly code: string;

  public constructor(command: ProjectCommandName, code: string, message: string) {
    super(message);
    this.name = "ProjectCommandError";
    this.command = command;
    this.code = code;
  }
}

/**
 * Raised when a command input fails the corresponding N02-01 JSON Schema
 * validation (or violates a command-level field rule such as "id is immutable").
 * `issues` lists `<instancePath>: <message>` entries so the caller can locate
 * every offending field.
 */
export class CommandValidationError extends ProjectCommandError {
  public readonly issues: readonly string[];

  public constructor(
    command: ProjectCommandName,
    issues: readonly string[],
    message?: string,
  ) {
    const prefix = message ?? `${command} input failed validation`;
    super(command, "validation_failed", `${prefix}: ${issues.join("; ")}`);
    this.name = "CommandValidationError";
    this.issues = issues;
  }
}

/** Raised when a command references a project id that does not exist. */
export class ProjectNotFoundError extends ProjectCommandError {
  public readonly projectId: string;

  public constructor(command: ProjectCommandName, projectId: string) {
    super(
      command,
      "project_not_found",
      `${command}: no project with id ${JSON.stringify(projectId)} exists.`,
    );
    this.name = "ProjectNotFoundError";
    this.projectId = projectId;
  }
}

/** Raised when a command references a shot id that does not exist. */
export class ShotNotFoundError extends ProjectCommandError {
  public readonly shotId: string;

  public constructor(command: ProjectCommandName, shotId: string) {
    super(command, "shot_not_found", `${command}: no shot with id ${JSON.stringify(shotId)} exists.`);
    this.name = "ShotNotFoundError";
    this.shotId = shotId;
  }
}

/**
 * Raised when a compare-and-swap command's `expectedHeadRevisionId` no longer
 * matches the project's canonical head (ACR-001 §6 / AI-16 `base revision`).
 * The command writes nothing; the caller must re-read the head and retry.
 */
export class StaleRevisionError extends ProjectCommandError {
  public readonly projectId: string;
  public readonly expectedRevisionId: string;
  /** The head actually observed, or `null` when the project has no head. */
  public readonly actualRevisionId: string | null;

  public constructor(
    command: ProjectCommandName,
    projectId: string,
    expectedRevisionId: string,
    actualRevisionId: string | null,
  ) {
    super(
      command,
      "stale-revision",
      `${command}: project ${JSON.stringify(projectId)} head is ` +
        `${actualRevisionId === null ? "absent" : JSON.stringify(actualRevisionId)} but ` +
        `${JSON.stringify(expectedRevisionId)} was expected; refusing a stale compare-and-swap.`,
    );
    this.name = "StaleRevisionError";
    this.projectId = projectId;
    this.expectedRevisionId = expectedRevisionId;
    this.actualRevisionId = actualRevisionId;
  }
}

/** Raised when a command references a revision id that does not exist. */
export class RevisionNotFoundError extends ProjectCommandError {
  public readonly revisionId: string;

  public constructor(command: ProjectCommandName, revisionId: string) {
    super(
      command,
      "revision_not_found",
      `${command}: no revision with id ${JSON.stringify(revisionId)} exists.`,
    );
    this.name = "RevisionNotFoundError";
    this.revisionId = revisionId;
  }
}
