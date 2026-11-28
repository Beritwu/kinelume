// M1-02 — host readiness-hook bridge.
//
// The native CDP harness exposes `globalThis.__VM_REGISTER_READINESS_HOOK__`;
// `__VM_READINESS__()` awaits every registered hook before a screenshot is
// taken. Production host components (locked fonts, brand fonts, media) register
// here instead of using a third-party video framework's delayRender API.
//
// The hook host is absent in the Node unit environment, so registration is a
// no-op there; the same component tree therefore renders deterministically in
// both Node SSR tests and the bundled Chrome document.

/** One asynchronous readiness gate awaited before screenshot capture. */
export type ReadinessHook = () => void | Promise<void>;

interface ReadinessHost {
  __VM_REGISTER_READINESS_HOOK__?: (hook: ReadinessHook, name?: string) => number;
}

/**
 * Register one readiness hook with the native host harness.
 *
 * Returns a disposer that deactivates the hook. The harness has no unregister
 * API (the array is append-only), so the wrapper stays in place but becomes a
 * synchronous no-op; a resolved hook never delays a later screenshot.
 */
export function registerReadinessHook(hook: ReadinessHook, name?: string): () => void {
  const host = globalThis as unknown as ReadinessHost;
  if (typeof host.__VM_REGISTER_READINESS_HOOK__ !== "function") {
    return () => undefined;
  }
  let active = true;
  host.__VM_REGISTER_READINESS_HOOK__(async () => {
    if (!active) return;
    await hook();
  }, name);
  return () => {
    active = false;
  };
}
