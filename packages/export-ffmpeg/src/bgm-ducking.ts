// M6-01 — BGM auto-ducking (pure FFmpeg `volume` envelope builder).
//
// Given the speech windows of a narration, build a deterministic FFmpeg volume
// filter that:
//
//   - holds the BGM at `baseGainDb` (default 0 dB) in silence;
//   - ramps down to `duckDb` (default -12 dB) over `attackFrames` (default 4)
//     BEFORE each speech window, so the bed is already ducked when speech starts;
//   - holds the ducked gain through the speech;
//   - ramps back to the base gain over `releaseFrames` (default 15) after speech.
//
// The envelope is sampled once per frame, collinear runs are compressed, and the
// result is emitted as a nested `if(lt(t,...))` expression plus the keyframes
// used to verify it. All arithmetic is deterministic and all numbers are
// formatted with fixed precision, so the same input always yields the same
// filter string.
//
// FFmpeg uses: `volume=volume='<expr>':eval=frame`, where `t` is the timestamp in
// seconds and the expression yields a LINEAR multiplier (dB converted with
// `10^(dB/20)`).

/** A half-open speech interval in milliseconds. */
export interface SpeechWindow {
  readonly startMs: number;
  readonly endMs: number;
}

/** Options for {@link buildBgmAutoDuckingFilter}. */
export interface BgmDuckingOptions {
  /** Ducked gain in dB; defaults to -12. Must be >= -120 and <= baseGainDb. */
  readonly duckDb?: number;
  /** Attack ramp length in frames; defaults to 4. */
  readonly attackFrames?: number;
  /** Release ramp length in frames; defaults to 15. */
  readonly releaseFrames?: number;
  /** Frames per second used to place the envelope; defaults to 30. */
  readonly fps?: number;
  /** Unducked gain in dB; defaults to 0. */
  readonly baseGainDb?: number;
}

/** Options for {@link normalizeSpeechWindows}. */
export interface NormalizeSpeechWindowsOptions {
  /** Merge windows separated by at most this many ms; defaults to 0 (touching merge). */
  readonly mergeGapMs?: number;
}

/** Envelope phase of a keyframe. */
export type BgmGainPhase = "base" | "attack" | "duck" | "release";

/** One verified point of the gain envelope. */
export interface BgmGainKeyframe {
  readonly frame: number;
  readonly timeMs: number;
  readonly gainDb: number;
  readonly gainLinear: number;
  readonly phase: BgmGainPhase;
}

/** Result of {@link buildBgmAutoDuckingFilter}. */
export interface BgmDuckingFilter {
  /** The complete FFmpeg filter, e.g. `volume=volume='...':eval=frame`. */
  readonly filter: string;
  /** The bare volume expression (for inspection/tests). */
  readonly expression: string;
  /** Compressed piecewise keyframes actually encoded by `expression`. */
  readonly keyframes: readonly BgmGainKeyframe[];
  /** Normalised (sorted, merged) speech windows the envelope was built from. */
  readonly speechWindows: readonly SpeechWindow[];
  readonly duckDb: number;
  readonly baseGainDb: number;
  readonly attackFrames: number;
  readonly releaseFrames: number;
  readonly fps: number;
}

const DEFAULT_DUCK_DB = -12;
const DEFAULT_ATTACK_FRAMES = 4;
const DEFAULT_RELEASE_FRAMES = 15;
const DEFAULT_FPS = 30;
const DEFAULT_BASE_GAIN_DB = 0;

function assertFinite(value: number, name: string): void {
  if (!Number.isFinite(value)) throw new RangeError(`${name} must be a finite number`);
}

function assertNonNegativeInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name} must be an integer >= 0`);
  }
}

function dbToLinear(db: number): number {
  return 10 ** (db / 20);
}

function linearToDb(linear: number): number {
  return 20 * Math.log10(linear);
}

function formatNumber(value: number): string {
  const normalized = Object.is(value, -0) ? 0 : value;
  return normalized.toFixed(6);
}

/**
 * Sort and merge overlapping/adjacent speech windows.
 *
 * Zero-length windows are dropped. Windows separated by at most `mergeGapMs`
 * are merged; the merged window spans from the first start to the last end.
 *
 * @throws RangeError for a malformed window or option.
 */
export function normalizeSpeechWindows(
  windows: readonly SpeechWindow[],
  options: NormalizeSpeechWindowsOptions = {},
): readonly SpeechWindow[] {
  if (!Array.isArray(windows)) {
    throw new RangeError("windows must be an array of SpeechWindow");
  }
  const mergeGapMs = options.mergeGapMs ?? 0;
  assertFinite(mergeGapMs, "mergeGapMs");
  if (mergeGapMs < 0) throw new RangeError("mergeGapMs must be >= 0");

  const valid: SpeechWindow[] = [];
  for (const [index, window] of windows.entries()) {
    if (
      window === null ||
      typeof window !== "object" ||
      typeof window.startMs !== "number" ||
      typeof window.endMs !== "number"
    ) {
      throw new RangeError(`windows[${index}] must be { startMs: number, endMs: number }`);
    }
    assertFinite(window.startMs, `windows[${index}].startMs`);
    assertFinite(window.endMs, `windows[${index}].endMs`);
    if (window.startMs < 0 || window.endMs < 0) {
      throw new RangeError(`windows[${index}] must not be negative`);
    }
    if (window.endMs < window.startMs) {
      throw new RangeError(`windows[${index}].endMs must be >= startMs`);
    }
    if (window.endMs === window.startMs) continue;
    valid.push({ startMs: window.startMs, endMs: window.endMs });
  }

  valid.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

  const merged: SpeechWindow[] = [];
  for (const window of valid) {
    const previous = merged[merged.length - 1];
    if (previous !== undefined && window.startMs <= previous.endMs + mergeGapMs) {
      merged[merged.length - 1] = {
        startMs: previous.startMs,
        endMs: Math.max(previous.endMs, window.endMs),
      };
    } else {
      merged.push(window);
    }
  }
  return merged;
}

interface EnvelopeParams {
  readonly windows: readonly SpeechWindow[];
  readonly attackMs: number;
  readonly releaseMs: number;
  readonly baseLinear: number;
  readonly duckLinear: number;
}

function localGainAt(timeMs: number, window: SpeechWindow, params: EnvelopeParams): number {
  const { attackMs, releaseMs, baseLinear, duckLinear } = params;
  const attackStart = window.startMs - attackMs;
  const releaseEnd = window.endMs + releaseMs;

  if (attackMs > 0) {
    if (timeMs <= attackStart) return baseLinear;
    if (timeMs < window.startMs) {
      const progress = (timeMs - attackStart) / (window.startMs - attackStart);
      return baseLinear + (duckLinear - baseLinear) * progress;
    }
  } else if (timeMs < window.startMs) {
    return baseLinear;
  }

  if (timeMs <= window.endMs) return duckLinear;
  if (releaseMs > 0 && timeMs < releaseEnd) {
    const progress = (timeMs - window.endMs) / (releaseEnd - window.endMs);
    return duckLinear + (baseLinear - duckLinear) * progress;
  }
  return baseLinear;
}

function envelopeGainAt(timeMs: number, params: EnvelopeParams): number {
  let gain = params.baseLinear;
  for (const window of params.windows) {
    const local = localGainAt(timeMs, window, params);
    if (local < gain) gain = local;
  }
  return gain;
}

function phaseAt(timeMs: number, params: EnvelopeParams): BgmGainPhase {
  for (const window of params.windows) {
    if (timeMs >= window.startMs && timeMs <= window.endMs) return "duck";
  }
  for (const window of params.windows) {
    const attackStart = Math.max(0, window.startMs - params.attackMs);
    if (timeMs >= attackStart && timeMs < window.startMs) return "attack";
  }
  for (const window of params.windows) {
    if (timeMs > window.endMs && timeMs < window.endMs + params.releaseMs) return "release";
  }
  return "base";
}

interface SamplePoint {
  readonly frame: number;
  readonly timeMs: number;
  readonly gainLinear: number;
}

function collinear(a: SamplePoint, b: SamplePoint, c: SamplePoint): boolean {
  const span = c.timeMs - a.timeMs;
  if (span === 0) return false;
  const predicted = a.gainLinear + ((c.gainLinear - a.gainLinear) * (b.timeMs - a.timeMs)) / span;
  return Math.abs(predicted - b.gainLinear) <= 1e-9;
}

function buildExpression(points: readonly SamplePoint[]): string {
  const last = points[points.length - 1] as SamplePoint;
  let expression = formatNumber(last.gainLinear);
  for (let index = points.length - 2; index >= 0; index -= 1) {
    const from = points[index] as SamplePoint;
    const to = points[index + 1] as SamplePoint;
    const fromSeconds = formatNumber(from.timeMs / 1000);
    const toSeconds = formatNumber(to.timeMs / 1000);
    const fromGain = formatNumber(from.gainLinear);
    const toGain = formatNumber(to.gainLinear);
    const segment =
      Math.abs(to.gainLinear - from.gainLinear) <= 1e-12
        ? fromGain
        : `${fromGain}+(${toGain}-${fromGain})*(t-${fromSeconds})/(${toSeconds}-${fromSeconds})`;
    expression = `if(lt(t,${toSeconds}),${segment},${expression})`;
  }
  return expression;
}

/**
 * Build a deterministic FFmpeg `volume` filter that ducks the BGM during speech.
 *
 * @throws RangeError for invalid options (fps, frame counts, dB values).
 */
export function buildBgmAutoDuckingFilter(
  windows: readonly SpeechWindow[],
  options: BgmDuckingOptions = {},
): BgmDuckingFilter {
  const duckDb = options.duckDb ?? DEFAULT_DUCK_DB;
  const attackFrames = options.attackFrames ?? DEFAULT_ATTACK_FRAMES;
  const releaseFrames = options.releaseFrames ?? DEFAULT_RELEASE_FRAMES;
  const fps = options.fps ?? DEFAULT_FPS;
  const baseGainDb = options.baseGainDb ?? DEFAULT_BASE_GAIN_DB;

  assertFinite(duckDb, "duckDb");
  assertFinite(baseGainDb, "baseGainDb");
  if (duckDb < -120) throw new RangeError("duckDb must be >= -120");
  if (duckDb > baseGainDb) throw new RangeError("duckDb must be <= baseGainDb");
  assertNonNegativeInteger(attackFrames, "attackFrames");
  assertNonNegativeInteger(releaseFrames, "releaseFrames");
  assertFinite(fps, "fps");
  if (fps <= 0) throw new RangeError("fps must be > 0");

  const speechWindows = normalizeSpeechWindows(windows);
  const baseLinear = dbToLinear(baseGainDb);
  const duckLinear = dbToLinear(duckDb);
  const attackMs = (attackFrames / fps) * 1000;
  const releaseMs = (releaseFrames / fps) * 1000;

  if (speechWindows.length === 0) {
    const expression = formatNumber(baseLinear);
    return {
      filter: `volume=volume='${expression}':eval=frame`,
      expression,
      keyframes: [
        {
          frame: 0,
          timeMs: 0,
          gainDb: baseGainDb,
          gainLinear: baseLinear,
          phase: "base",
        },
      ],
      speechWindows,
      duckDb,
      baseGainDb,
      attackFrames,
      releaseFrames,
      fps,
    };
  }

  const params: EnvelopeParams = {
    windows: speechWindows,
    attackMs,
    releaseMs,
    baseLinear,
    duckLinear,
  };

  const lastWindow = speechWindows[speechWindows.length - 1] as SpeechWindow;
  const totalMs = lastWindow.endMs + releaseMs;
  const totalFrames = Math.max(1, Math.ceil((totalMs / 1000) * fps));

  const points: SamplePoint[] = [];
  for (let frame = 0; frame <= totalFrames; frame += 1) {
    const timeMs = (frame / fps) * 1000;
    points.push({ frame, timeMs, gainLinear: envelopeGainAt(timeMs, params) });
  }

  const compressed: SamplePoint[] = [];
  for (const point of points) {
    while (compressed.length >= 2) {
      const a = compressed[compressed.length - 2] as SamplePoint;
      const b = compressed[compressed.length - 1] as SamplePoint;
      if (!collinear(a, b, point)) break;
      compressed.pop();
    }
    compressed.push(point);
  }

  const keyframes: BgmGainKeyframe[] = compressed.map((point) => {
    const gainDb = linearToDb(point.gainLinear);
    return {
      frame: point.frame,
      timeMs: point.timeMs,
      gainDb,
      gainLinear: point.gainLinear,
      phase: phaseAt(point.timeMs, params),
    };
  });

  const expression = buildExpression(compressed);
  return {
    filter: `volume=volume='${expression}':eval=frame`,
    expression,
    keyframes,
    speechWindows,
    duckDb,
    baseGainDb,
    attackFrames,
    releaseFrames,
    fps,
  };
}
