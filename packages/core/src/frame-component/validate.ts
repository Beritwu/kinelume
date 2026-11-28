// FP09-single-remotion-host — FrameComponent source validator + runtime guard
// (ACR-FACTORY-C-HOST-001 §6 item 1; node document §6 "校验器", §10/§11).
//
// Two enforcement layers, both fail-closed and both deterministic:
//
//   1. STATIC (validateFrameComponentSource): a pure, structural scan of a
//      component's source text. It strips comments and string literals first,
//      then refuses any wall-clock read, `Math.random`, or network call. It never
//      parses, imports or evaluates the code (I-1/I-9).
//   2. RUNTIME (runFrameComponent + installPurityGuards): before a component
//      renders, the host replaces the forbidden globals with throwing stubs for
//      the duration of the call, so a component that reaches a wall clock or the
//      network fails closed even if the static scan were bypassed.
//
// `defineFrameComponent` runs layer 1 at definition; `runFrameComponent` runs
// layer 2 at render. A violation is always a structured FrameComponentError.
import {
  FrameComponentError,
  type FrameComponent,
  type FrameComponentReadiness,
  type FrameComponentViolation,
  type FrameComponentViolationCode,
  type FrameComponentValidation,
  type FrameRenderContext,
} from "./contract.js";

/** A component declaration validated at definition time. */
export interface FrameComponentDefinition<TProps = unknown> {
  readonly id: string;
  readonly version: string;
  /**
   * The component module's own source text. It is validated statically (layer 1)
   * and is never evaluated; for a component admitted through the FP02 document
   * path this is the admitted document source.
   */
  readonly source: string;
  readonly render: (context: FrameRenderContext<TProps>) => unknown;
  /** Optional readiness producer; defaults to always-ready. */
  readonly readiness?: (context: FrameRenderContext<TProps>) => FrameComponentReadiness;
}

/**
 * Removes `//` line comments, `/* ... *\/` block comments and the content of
 * quoted string literals so a token that only appears in a comment or a string
 * is not mistaken for a call. Quoted delimiters are preserved.
 */
export function stripCommentsAndStrings(source: string): string {
  let out = "";
  let index = 0;
  const length = source.length;
  while (index < length) {
    const char = source[index];
    const next = source[index + 1];
    if (char === "/" && next === "/") {
      while (index < length && source[index] !== "\n") index += 1;
    } else if (char === "/" && next === "*") {
      index += 2;
      while (index < length && !(source[index] === "*" && source[index + 1] === "/")) index += 1;
      index += 2;
    } else if (char === '"' || char === "'" || char === "`") {
      const quote = char;
      out += quote;
      index += 1;
      while (index < length) {
        if (source[index] === "\\") {
          index += 2;
          continue;
        }
        if (source[index] === quote) {
          index += 1;
          break;
        }
        index += 1;
      }
      out += quote;
    } else {
      out += char;
      index += 1;
    }
  }
  return out;
}

const WALL_CLOCK = /\bDate\s*\.\s*now\s*\(|\bnew\s+Date\b|\bperformance\s*\.\s*now\s*\(|\bDate\s*\(\s*\)/;
const NONDETERMINISTIC_RNG = /\bMath\s*\.\s*random\s*\(/;
// FP10 (ACR-VL-08): the network class also covers an external image/element load
// and a worker/script fetch, which are the other ways a component can reach the
// network from inside the page.
const NETWORK =
  /\bfetch\s*\(|\bnew\s+XMLHttpRequest\b|\bXMLHttpRequest\s*\(|\bnew\s+WebSocket\b|\bnew\s+EventSource\b|\bnavigator\s*\.\s*sendBeacon\b|\bnew\s+Image\b|\bnew\s+Worker\b|\bimportScripts\s*\(/;

/**
 * Statically validate a component source for frame purity.
 *
 * Pure and deterministic: same source, same result. Returns every violation
 * found (never throws for a violating source; the caller decides how to refuse).
 */
export function validateFrameComponentSource(source: string): FrameComponentValidation {
  if (typeof source !== "string" || source.trim().length === 0) {
    return {
      ok: false,
      violations: [
        {
          code: "FRAME_COMPONENT_INVALID_SOURCE",
          message: "the component source is empty or not a string.",
        },
      ],
    };
  }
  const scanned = stripCommentsAndStrings(source);
  const violations: FrameComponentViolation[] = [];
  const check = (regex: RegExp, code: FrameComponentViolationCode, message: string): void => {
    if (regex.test(scanned)) {
      violations.push({ code, message });
    }
  };
  check(
    WALL_CLOCK,
    "FRAME_COMPONENT_WALL_CLOCK",
    "the component reads a wall clock (Date.now / performance.now / new Date); a frame must " +
      "derive from the virtual clock (props.time / frame), never from wall time.",
  );
  check(
    NONDETERMINISTIC_RNG,
    "FRAME_COMPONENT_NONDETERMINISTIC_RNG",
    "the component calls Math.random; determinism requires the host-provided seeded rng.",
  );
  check(
    NETWORK,
    "FRAME_COMPONENT_NETWORK",
    "the component performs a network call (fetch / XMLHttpRequest / WebSocket / EventSource / " +
      "sendBeacon); the host runs in a no-network process (I-7).",
  );
  return { ok: violations.length === 0, violations };
}

/** A definition whose source is validated before the component is handed out. */
export function defineFrameComponent<TProps = unknown>(
  definition: FrameComponentDefinition<TProps>,
): FrameComponent<TProps> {
  const validation = validateFrameComponentSource(definition.source);
  const first = validation.violations[0];
  if (!validation.ok && first !== undefined) {
    throw new FrameComponentError(first);
  }
  return {
    id: definition.id,
    version: definition.version,
    render: definition.render,
    readiness: definition.readiness ?? ((): FrameComponentReadiness => ({ ready: true, pending: [] })),
  };
}

/** The violation delivered by a runtime purity guard. */
interface PurityGuard {
  /** Restore every replaced global exactly as it was. */
  restore(): void;
  /** Violations observed while the guard was installed (even if swallowed). */
  violations(): readonly FrameComponentViolation[];
}

type GlobalRecord = Record<string, unknown>;

function setGlobal(record: GlobalRecord, key: string, value: unknown): void {
  try {
    record[key] = value;
  } catch {
    // A frozen global (e.g. a locked-down worker) cannot be replaced. The static
    // validator still gates the source, so this degrades detection, not the
    // contract: the component is refused upstream if its source is impure.
  }
}

function makeThrower(
  code: FrameComponentViolationCode,
  message: string,
  record: FrameComponentViolation[],
): () => never {
  // A plain `function` (not an arrow) so the stub also works as a CONSTRUCTOR:
  // `new Image()` / `new Worker()` must reach this thrower, not a "not a
  // constructor" TypeError (FP10 network class).
  function thrower(): never {
    const violation: FrameComponentViolation = { code, message };
    if (!record.some((entry) => entry.code === code)) record.push(violation);
    throw new FrameComponentError(violation);
  }
  return thrower;
}

/**
 * Install throwing stubs over the wall-clock and network globals for the
 * duration of one component render. Returns a handle to restore them and to read
 * any violation the component may have swallowed.
 */
export function installPurityGuards(): PurityGuard {
  const target = globalThis as unknown as GlobalRecord;
  const windowObject =
    typeof target["window"] === "object" && target["window"] !== null
      ? (target["window"] as GlobalRecord)
      : undefined;
  const violations: FrameComponentViolation[] = [];

  const savedDate = target["Date"];
  const savedPerformance = target["performance"];
  const savedPerformanceNow =
    typeof savedPerformance === "object" && savedPerformance !== null
      ? (savedPerformance as GlobalRecord)["now"]
      : undefined;
  const savedMathRandom = Math.random;
  const savedFetch = target["fetch"];
  const savedXhr = target["XMLHttpRequest"];
  const savedWebSocket = target["WebSocket"];
  const savedEventSource = target["EventSource"];
  const savedImage = target["Image"];
  const savedWorker = target["Worker"];
  const savedImportScripts = target["importScripts"];
  const hadFetch = "fetch" in target;
  const hadXhr = "XMLHttpRequest" in target;
  const hadWebSocket = "WebSocket" in target;
  const hadEventSource = "EventSource" in target;
  const hadImage = "Image" in target;
  const hadWorker = "Worker" in target;
  const hadImportScripts = "importScripts" in target;

  const wallClock = makeThrower(
    "FRAME_COMPONENT_WALL_CLOCK",
    "wall-clock access (Date / Date.now / performance.now) is forbidden inside a frame-pure component.",
    violations,
  );
  const wallClass = function ThrowingDate(): never {
    return wallClock();
  } as unknown;
  (wallClass as GlobalRecord)["now"] = wallClock;
  const network = makeThrower(
    "FRAME_COMPONENT_NETWORK",
    "network access (fetch / XMLHttpRequest / WebSocket / EventSource / Image / Worker / importScripts) is forbidden inside a frame-pure component.",
    violations,
  );
  const rngStub = makeThrower(
    "FRAME_COMPONENT_NONDETERMINISTIC_RNG",
    "Math.random is forbidden inside a frame-pure component; use the host-provided seeded rng.",
    violations,
  );

  setGlobal(target, "Date", wallClass);
  if (windowObject !== undefined) setGlobal(windowObject, "Date", wallClass);
  if (typeof savedPerformance === "object" && savedPerformance !== null) {
    setGlobal(savedPerformance as GlobalRecord, "now", wallClock);
  }
  Math.random = rngStub as unknown as () => number;
  setGlobal(target, "fetch", network);
  setGlobal(target, "XMLHttpRequest", network);
  setGlobal(target, "WebSocket", network);
  setGlobal(target, "EventSource", network);
  setGlobal(target, "Image", network);
  setGlobal(target, "Worker", network);
  setGlobal(target, "importScripts", network);
  if (windowObject !== undefined) {
    setGlobal(windowObject, "fetch", network);
    setGlobal(windowObject, "XMLHttpRequest", network);
    setGlobal(windowObject, "WebSocket", network);
    setGlobal(windowObject, "EventSource", network);
    setGlobal(windowObject, "Image", network);
    setGlobal(windowObject, "Worker", network);
    setGlobal(windowObject, "importScripts", network);
  }

  const restoreGlobal = (key: string, value: unknown, had: boolean): void => {
    if (had) setGlobal(target, key, value);
    else {
      try {
        delete target[key];
      } catch {
        /* frozen global: nothing to restore */
      }
    }
  };

  return {
    violations: () => violations,
    restore(): void {
      setGlobal(target, "Date", savedDate);
      if (windowObject !== undefined) setGlobal(windowObject, "Date", savedDate);
      if (typeof savedPerformance === "object" && savedPerformance !== null) {
        setGlobal(savedPerformance as GlobalRecord, "now", savedPerformanceNow);
      }
      Math.random = savedMathRandom;
      restoreGlobal("fetch", savedFetch, hadFetch);
      restoreGlobal("XMLHttpRequest", savedXhr, hadXhr);
      restoreGlobal("WebSocket", savedWebSocket, hadWebSocket);
      restoreGlobal("EventSource", savedEventSource, hadEventSource);
      restoreGlobal("Image", savedImage, hadImage);
      restoreGlobal("Worker", savedWorker, hadWorker);
      restoreGlobal("importScripts", savedImportScripts, hadImportScripts);
      if (windowObject !== undefined) {
        setGlobal(windowObject, "fetch", savedFetch);
        setGlobal(windowObject, "XMLHttpRequest", savedXhr);
        setGlobal(windowObject, "WebSocket", savedWebSocket);
        setGlobal(windowObject, "EventSource", savedEventSource);
        setGlobal(windowObject, "Image", savedImage);
        setGlobal(windowObject, "Worker", savedWorker);
        setGlobal(windowObject, "importScripts", savedImportScripts);
      }
    },
  };
}

/**
 * Render one frame of a component inside the runtime purity guard.
 *
 * The component must declare itself ready; otherwise the call fails closed with
 * `FRAME_COMPONENT_NOT_READY`. While `render` runs, every forbidden global is a
 * throwing stub, so a wall-clock or network access is refused even if it was
 * swallowed: the guard's collected violations are re-checked after the call.
 */
export function runFrameComponent<TProps>(
  component: FrameComponent<TProps>,
  context: FrameRenderContext<TProps>,
): unknown {
  const readiness = component.readiness(context);
  if (!readiness.ready) {
    throw new FrameComponentError({
      code: "FRAME_COMPONENT_NOT_READY",
      message:
        `component ${JSON.stringify(component.id)} declared its resources are not ready` +
        (readiness.pending.length > 0 ? ` (pending: ${readiness.pending.join(", ")})` : "") +
        "; a frame cannot be rendered.",
    });
  }
  const guard = installPurityGuards();
  try {
    const output = component.render(context);
    const swallowed = guard.violations()[0];
    if (swallowed !== undefined) {
      throw new FrameComponentError(swallowed);
    }
    return output;
  } catch (error) {
    if (error instanceof FrameComponentError) throw error;
    throw new FrameComponentError(
      {
        code: "FRAME_COMPONENT_THREW",
        message: `component ${JSON.stringify(component.id)} threw while rendering: ${
          error instanceof Error ? error.message : String(error)
        }`,
      },
      { cause: error },
    );
  } finally {
    guard.restore();
  }
}
