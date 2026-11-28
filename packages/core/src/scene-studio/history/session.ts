// ACR-SCENE-STUDIO-001: ST-06 pure part: an in-memory stand-in for the
// server-side commit path, used only to exercise the sequences of spec 4.3 on ONE
// source of truth. There is no storage, no CAS, no CAS-conflict handling here (those
// are ST-06/ST-07 production concerns); the staging-then-swap commit models "all or
// nothing" so failure-injection tests can show nothing leaks on failure.
import { canonicalizeSceneJson, validateMotionSceneValue } from "../fp52.js";
import type { MotionScene } from "../fp52.js";
import type { Conflict } from "../errors.js";
import { StudioError } from "../errors.js";
import { diffScene } from "../diff/diff-scene.js";
import { threeWayMerge } from "../merge/merge.js";
import type { MergeOptions } from "../merge/merge.js";
import { applyOps } from "../ops/apply.js";
import type { Op, Rec } from "../ops/types.js";
import { bumpEpochs, epochKey, initialEpochs, planUndo } from "./undo.js";
import type { Epochs, JournalEntry } from "./undo.js";

export type SessionResult =
  | {
      readonly ok: true;
      readonly revision: number;
      readonly entry: JournalEntry;
      readonly conflicts: Conflict[];
      readonly replayed?: true;
    }
  | {
      readonly ok: true;
      readonly revision: number;
      readonly noop: true;
      readonly conflicts: Conflict[];
      readonly entry?: undefined;
    }
  | {
      readonly ok: false;
      readonly code: "undo-blocked" | "already-undone" | "op-id-reused" | "rejected" | "not-found";
      readonly conflicts: Conflict[];
      readonly error?: StudioError;
    };

export type InjectPoint = "after-revision" | "after-journal" | "before-commit";

export interface SessionOptions {
  /** Failure injection for rollback tests: may throw at a named commit point. */
  readonly inject?: (point: InjectPoint) => void;
  readonly mergePrefer?: MergeOptions["prefer"];
}

interface State {
  readonly revisions: MotionScene[];
  readonly journal: JournalEntry[];
  readonly epochs: Epochs;
  readonly results: Map<string, { hash: string; result: SessionResult }>;
  lastAi: MotionScene;
  redo: string[];
}

export class SceneSession {
  private state: State;
  private readonly options: SessionOptions;

  public constructor(initial: MotionScene, options: SessionOptions = {}) {
    const v = validateMotionSceneValue(initial).scene;
    this.options = options;
    this.state = {
      revisions: [v],
      journal: [],
      epochs: initialEpochs(v),
      results: new Map(),
      lastAi: v,
      redo: [],
    };
  }

  public get head(): MotionScene {
    return this.state.revisions[this.state.revisions.length - 1]!;
  }

  public get revisionCount(): number {
    return this.state.revisions.length;
  }

  public get journal(): readonly JournalEntry[] {
    return this.state.journal;
  }

  public revision(n: number): MotionScene | undefined {
    return this.state.revisions[n];
  }

  public epoch(comp: string, layerId: string): number | undefined {
    return this.state.epochs.get(epochKey(comp, layerId));
  }

  private replay(opId: string, hash: string): SessionResult | undefined {
    const seen = this.state.results.get(opId);
    if (seen === undefined) {
      return undefined;
    }
    if (seen.hash !== hash) {
      return {
        ok: false,
        code: "op-id-reused",
        conflicts: [
          {
            code: "op-id-reused",
            address: opId,
            message: "this opId was used with a different payload",
          },
        ],
      };
    }
    const r = seen.result;
    return r.ok && "entry" in r && r.entry !== undefined ? { ...r, replayed: true } : r;
  }

  /** All-or-nothing commit: stage everything, run injected failures, then swap. */
  private commit(
    next: MotionScene,
    entry: Omit<JournalEntry, "revisionBefore" | "revisionAfter" | "epochs">,
    recs: readonly Rec[],
    transitions: Parameters<typeof bumpEpochs>[1],
    opId: string,
    hash: string,
    extra: { redoClear?: boolean; redoPush?: string; redoPop?: boolean; lastAi?: MotionScene } = {},
  ): SessionResult {
    const s = this.state;
    const epochs: Epochs = new Map(s.epochs);
    bumpEpochs(epochs, transitions);
    const touched: Record<string, number> = {};
    for (const rec of recs) {
      if ("layerId" in rec) {
        const k = epochKey(rec.comp, rec.layerId);
        touched[k] = epochs.get(k) ?? 0;
      }
    }
    const full: JournalEntry = {
      ...entry,
      revisionBefore: s.revisions.length - 1,
      revisionAfter: s.revisions.length,
      recs,
      epochs: touched,
    };
    const revisions = [...s.revisions, next];
    this.options.inject?.("after-revision");
    const journal = [...s.journal, full];
    this.options.inject?.("after-journal");
    const result: SessionResult = {
      ok: true,
      revision: revisions.length - 1,
      entry: full,
      conflicts: [],
    };
    const results = new Map(s.results);
    results.set(opId, { hash, result });
    this.options.inject?.("before-commit");
    let redo = s.redo;
    if (extra.redoClear === true) {
      redo = [];
    }
    if (extra.redoPop === true) {
      redo = redo.slice(0, -1);
    }
    if (extra.redoPush !== undefined) {
      redo = [...redo, extra.redoPush];
    }
    this.state = { revisions, journal, epochs, results, lastAi: extra.lastAi ?? s.lastAi, redo };
    return result;
  }

  /** A human edit made of ops; the redo list is cleared by a new human edit. */
  public humanEdit(opId: string, ops: readonly Op[], groupId = opId): SessionResult {
    const hash = canonicalizeSceneJson(ops);
    const replayed = this.replay(opId, hash);
    if (replayed !== undefined) {
      return replayed;
    }
    let applied;
    try {
      applied = applyOps(this.head, ops);
    } catch (error) {
      if (error instanceof StudioError) {
        return { ok: false, code: "rejected", conflicts: [], error };
      }
      throw error;
    }
    if (applied.recs.length === 0) {
      return { ok: true, revision: this.revisionCount - 1, noop: true, conflicts: [] };
    }
    const transitions = diffScene(this.head, applied.scene).presenceTransitions;
    return this.commit(
      applied.scene,
      { opId, actor: "human", groupId, recs: applied.recs },
      applied.recs,
      transitions,
      opId,
      hash,
      { redoClear: true },
    );
  }

  /**
   * An AI whole-document replacement. Lands as a field-wise three-way merge over the
   * document the AI last wrote (`base`), so what the AI did not change keeps the
   * head's value (a human's drag survives). Recorded with actor `ai`; it is NOT a
   * barrier: earlier human entries stay undoable. The redo list is kept.
   */
  public aiReplace(opId: string, document: MotionScene, groupId = opId): SessionResult {
    const hash = canonicalizeSceneJson(document);
    const replayed = this.replay(opId, hash);
    if (replayed !== undefined) {
      return replayed;
    }
    let doc: MotionScene;
    try {
      doc = validateMotionSceneValue(document).scene;
    } catch (error) {
      return {
        ok: false,
        code: "rejected",
        conflicts: [{ code: "invariant", address: "$", message: (error as Error).message }],
      };
    }
    const merge = threeWayMerge(this.state.lastAi, this.head, doc, {
      prefer: this.options.mergePrefer ?? "mine",
    });
    const d = diffScene(this.head, merge.merged);
    if (d.recs.length === 0) {
      this.state = { ...this.state, lastAi: doc };
      return { ok: true, revision: this.revisionCount - 1, noop: true, conflicts: merge.conflicts };
    }
    const result = this.commit(
      merge.merged,
      { opId, actor: "ai", groupId, recs: d.recs, overridden: merge.overridden },
      d.recs,
      d.presenceTransitions,
      opId,
      hash,
      { lastAi: doc },
    );
    return result.ok && "entry" in result && result.entry !== undefined
      ? { ...result, conflicts: merge.conflicts }
      : result;
  }

  /** The newest human entry that is neither an undo nor already undone. */
  public latestUndoable(): JournalEntry | undefined {
    const undone = new Set(
      this.state.journal.filter((e) => e.undoes !== undefined).map((e) => e.undoes),
    );
    for (let i = this.state.journal.length - 1; i >= 0; i -= 1) {
      const e = this.state.journal[i]!;
      if (e.actor === "human" && e.undoes === undefined && !undone.has(e.opId)) {
        return e;
      }
    }
    return undefined;
  }

  /** Undo one entry (default: the newest undoable human entry) as a NEW revision. */
  public undo(opId: string, targetOpId?: string): SessionResult {
    const hash = `undo:${targetOpId ?? "latest"}`;
    const replayed = this.replay(opId, hash);
    if (replayed !== undefined) {
      return replayed;
    }
    const target =
      targetOpId === undefined
        ? this.latestUndoable()
        : this.state.journal.find((e) => e.opId === targetOpId);
    if (target === undefined) {
      return { ok: false, code: "not-found", conflicts: [] };
    }
    const alreadyUndone = this.state.journal.some(
      (e) => e.undoes === target.opId && !this.state.journal.some((r) => r.undoes === e.opId),
    );
    if (alreadyUndone) {
      return {
        ok: false,
        code: "already-undone",
        conflicts: [
          { code: "already-undone", address: target.opId, message: "this entry is already undone" },
        ],
      };
    }
    return this.applyPlan(opId, hash, target, "undo");
  }

  /** Redo = undo of the newest un-redone undo entry; the same preconditions apply. */
  public redo(opId: string): SessionResult {
    const hash = "redo:latest";
    const replayed = this.replay(opId, hash);
    if (replayed !== undefined) {
      return replayed;
    }
    const top = this.state.redo[this.state.redo.length - 1];
    const target = top === undefined ? undefined : this.state.journal.find((e) => e.opId === top);
    if (target === undefined) {
      return { ok: false, code: "not-found", conflicts: [] };
    }
    return this.applyPlan(opId, hash, target, "redo");
  }

  private applyPlan(
    opId: string,
    hash: string,
    target: JournalEntry,
    mode: "undo" | "redo",
  ): SessionResult {
    const plan = planUndo(target, this.head, this.state.epochs);
    if (plan.recs.length === 0) {
      return { ok: false, code: "undo-blocked", conflicts: plan.conflicts };
    }
    let applied;
    try {
      applied = applyOps(this.head, plan.recs, { strict: true });
    } catch (error) {
      if (error instanceof StudioError) {
        return {
          ok: false,
          code: "undo-blocked",
          conflicts: [
            ...plan.conflicts,
            { code: "invariant", address: "$", message: error.message },
          ],
        };
      }
      throw error;
    }
    const transitions = diffScene(this.head, applied.scene).presenceTransitions;
    const redoOps: { redoPush?: string; redoPop?: boolean } =
      mode === "undo" ? { redoPush: opId } : { redoPop: true };
    const result = this.commit(
      applied.scene,
      { opId, actor: "human", groupId: opId, recs: applied.recs, undoes: target.opId },
      applied.recs,
      transitions,
      opId,
      hash,
      redoOps,
    );
    return result.ok && "entry" in result && result.entry !== undefined
      ? { ...result, conflicts: plan.conflicts }
      : result;
  }
}
