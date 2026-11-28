// N02-06 Project Command API — in-process serialization lock.
//
// Implements node document §6.2 ("单写者串行化机制") and the §9 single-writer
// serialization contract: every command runs to completion before the next one
// starts, so callers never observe two interleaved writes. This is the physical
// implementation of the v1 single-writer constraint of ARCHITECTURE.md §7-1
// ("Capability 的冲突裁决降级为 v1 单写者约束（Core 串行化 Capability 调用）").
//
// Scope / limitation (documented in node §6.2 and §9): the guarantee is
// IN-PROCESS ONLY. It serializes all commands sharing one `ProjectStoreConnection`
// within one Node.js process; it does NOT provide cross-process or distributed
// locking. v1 is single-process single-machine (ARCHITECTURE.md §1), so no
// cross-process guarantee is required.
//
// Why a queue and not just synchronous execution: the SQLite driver used by
// `@motion/project-store` is synchronous today, but the frozen command contract
// is asynchronous (each command returns a Promise). The queue makes the
// serialization explicit and keeps it correct if a command body later awaits.

/** A FIFO, fail-open mutex that runs at most one task at a time. */
export interface SerializeLock {
  /**
   * Runs `task` after every previously submitted task has settled, and resolves
   * with `task`'s result. A rejected task does not block later tasks.
   */
  runExclusive<T>(task: () => T | Promise<T>): Promise<T>;
}

/**
 * Creates a fresh serialization lock. Callers that must serialize against each
 * other (all commands bound to one store connection) should share one instance;
 * {@link getCommandLock} provides that sharing automatically.
 */
export function createSerializeLock(): SerializeLock {
  // `tail` is a promise that always settles, so chaining onto it can never
  // reject and skip a queued task.
  let tail: Promise<unknown> = Promise.resolve();

  return {
    runExclusive<T>(task: () => T | Promise<T>): Promise<T> {
      const result = tail.then(() => task());
      tail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
  };
}

const LOCKS = new WeakMap<object, SerializeLock>();

/**
 * Returns the process-wide lock shared by every command bound to `owner` (a
 * `ProjectStoreConnection`). Commands on one connection therefore serialize
 * with each other even if the caller builds several command API instances.
 * Different connections get independent locks because they write different
 * databases.
 */
export function getCommandLock(owner: object): SerializeLock {
  const existing = LOCKS.get(owner);
  if (existing) {
    return existing;
  }
  const created = createSerializeLock();
  LOCKS.set(owner, created);
  return created;
}
