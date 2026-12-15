/** One read in flight, one trailing refresh, and bounded wakeups. Stopping a
 * cycle discards late success/failure without cancelling a rotating session. */
export function createInboxRefresh<T>(options: {
  read: () => Promise<T>;
  received: (value: T) => void;
  failed: (error: unknown) => number;
  now?: () => number;
  minimumMs?: number;
}) {
  let stopped = false, dirty = false, running = false, notBefore = 0, revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const now = options.now ?? Date.now;
  const minimumMs = options.minimumMs ?? 1000;
  function pump() {
    if (stopped || running || !dirty || timer !== undefined) return;
    const delay = Math.max(0, notBefore - now());
    if (delay > 0) {
      timer = setTimeout(() => { timer = undefined; pump(); }, delay);
      return;
    }
    running = true;
    dirty = false;
    const start = revision;
    void (async () => {
      // Strict Mode's discarded setup and scope changes cannot start late reads.
      await Promise.resolve();
      if (stopped) return;
      try {
        const result = await options.read();
        if (!stopped && start === revision) options.received(result);
      } catch (error) {
        if (!stopped && start === revision) notBefore = now() + Math.max(minimumMs, options.failed(error));
      } finally {
        running = false;
        notBefore = Math.max(notBefore, now() + minimumMs);
        pump();
      }
    })();
  }
  return {
    refresh() { if (!stopped) { dirty = true; pump(); } },
    invalidate() { if (!stopped) { revision++; dirty = true; pump(); } },
    stop() { stopped = true; dirty = false; if (timer !== undefined) clearTimeout(timer); timer = undefined; },
  };
}
