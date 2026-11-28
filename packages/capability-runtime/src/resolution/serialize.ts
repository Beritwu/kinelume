// Per-key strict FIFO serialization (N03-04-capability-resolution-validation).
//
// The v1 single-writer constraint (docs/construction/ARCHITECTURE.md §7-1) is
// realized here as a promise-chain queue: tasks sharing a key run strictly one
// after another, in arrival order, with no interleaving window. Tasks with
// different keys are independent.
//
// This is deliberately the ONLY coordination primitive in this node. There is
// no concurrency-resolution engine and no write-combining strategy (node doc
// §6/§8; ARCHITECTURE.md §7-1). The queue only ORDERS whole tasks; it never
// inspects or reconciles what they write.

/**
 * Create a queue factory that serializes async tasks by string key.
 *
 * Each call to the returned `runExclusive(key, task)` chains `task` after every
 * previously enqueued task with the same key. `task` only starts once the prior
 * same-key task has fully settled, so there is no concurrent critical section
 * for a given key. A rejected task never breaks the chain for later tasks.
 */
export function createSerialQueue(): <T>(
  key: string,
  task: () => Promise<T> | T,
) => Promise<T> {
  const tails = new Map<string, Promise<void>>();

  return function runExclusive<T>(
    key: string,
    task: () => Promise<T> | T,
  ): Promise<T> {
    const previous = tails.get(key) ?? Promise.resolve();
    const result = previous.then(() => task());
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    tails.set(key, settled);
    settled.then(() => {
      if (tails.get(key) === settled) {
        tails.delete(key);
      }
    });
    return result;
  };
}
