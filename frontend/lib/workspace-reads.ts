/** Coalesce only unfinished reads for the exact same workspace and lifecycle.
 * There is deliberately no TTL, completed-result cache, or authorization decision.
 */
export function createWorkspaceReads<T>() {
  let pending: { path: string; result: Promise<T> } | undefined;

  return {
    run(path: string, read: () => Promise<T>): Promise<T> {
      if (pending?.path === path) return pending.result;

      const result = Promise.resolve().then(read);
      pending = { path, result };
      const release = () => {
        // An invalidation may have started a newer request for this path.
        if (pending?.result === result) pending = undefined;
      };
      void result.then(release, release);
      return result;
    },
    invalidate() {
      // Consumers also invalidate their render revision. Do not cancel a rotating
      // refresh or retry an uncertain mutation just because a component unmounts.
      pending = undefined;
    },
  };
}
