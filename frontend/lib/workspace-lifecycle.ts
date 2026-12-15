import type { CurrentUser } from '@medcore/types';
import type { createWorkspaceReads } from './workspace-reads';

/** Any change in authorized scope must remount the entire authenticated subtree. */
export function workspaceScopeKey(user: CurrentUser): string {
  return JSON.stringify([
    user.id,
    user.hospitalId,
    user.role,
    user.patientId ?? null,
    user.doctorId ?? null,
    [...new Set(user.permissions)].sort(),
  ]);
}

/** Keep the exact verified profile reference when its entire safe projection is unchanged.
 * Resource panels depend on `user` and deliberately clear old rows when its identity
 * changes. A newly allocated but equivalent profile must not trigger those effects.
 * This is render identity only: every session check still goes to the server.
 */
export function reconcileWorkspaceUser(
  previous: CurrentUser | undefined,
  next: CurrentUser,
): CurrentUser {
  if (
    previous &&
    workspaceScopeKey(previous) === workspaceScopeKey(next) &&
    previous.name === next.name &&
    previous.email === next.email &&
    previous.active === next.active &&
    previous.emailVerified === next.emailVerified &&
    previous.phoneVerified === next.phoneVerified
  )
    return previous;
  return next;
}

/** The fixed veil is outside the workspace and its dialog portals. */
export function setWorkspaceShield(
  root: Pick<HTMLElement, 'toggleAttribute'>,
  active: boolean,
) {
  root.toggleAttribute('data-medcore-session-check', active);
}

type Callbacks<T> = {
  visible: () => boolean;
  read: () => Promise<T>;
  checking: (preserve: boolean) => void;
  cover: (discard: boolean) => void;
  verified: (result: T) => void;
  failed: (error: unknown) => void;
  settled: () => void;
};

/** Preserve drafts only for ordinary visibility changes and same-scope periodic checks.
 * No completed authorization is cached. Stale completions cannot uncover a newer check.
 */
export function createWorkspaceLifecycle<T>(
  path: string,
  reads: ReturnType<typeof createWorkspaceReads<T>>,
  callbacks: Callbacks<T>,
) {
  let revision = 0;
  let stopped = false;

  function conceal(discard: boolean) {
    if (stopped) return;
    reads.invalidate();
    revision++;
    callbacks.cover(discard);
  }

  async function check(preserve: boolean) {
    if (stopped || !callbacks.visible()) return;
    const request = ++revision;
    const current = () => !stopped && request === revision;
    callbacks.checking(preserve);
    try {
      const result = await reads.run(path, callbacks.read);
      if (current()) callbacks.verified(result);
    } catch (error) {
      if (current()) callbacks.failed(error);
    } finally {
      if (current()) callbacks.settled();
    }
  }

  return {
    start: () => check(false),
    retry: () => check(false),
    hide: () => conceal(false),
    resume: () => {
      conceal(false);
      return check(true);
    },
    periodic: () => check(true),
    sessionChanged: () => {
      conceal(true);
      return check(false);
    },
    pageHide: () => conceal(true),
    restore: () => {
      conceal(true);
      return check(false);
    },
    stop: () => {
      stopped = true;
      revision++;
      // The next Strict Mode setup may join an unfinished same-path read.
      // Security events always invalidate the slot explicitly.
    },
  };
}
