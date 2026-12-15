import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { workspaceKind } from './auth-client';
import { hasRefreshCookie } from './guest-entry';

/** Cookie presence selects the live shell, not an authenticated identity. The API validates it. */
export async function needsLiveWorkspace(preview: unknown): Promise<boolean> {
  const jar = await cookies();
  const hasCookie = hasRefreshCookie(jar);
  const kind = workspaceKind(process.env.NODE_ENV, preview, hasCookie);
  if (kind === 'login') redirect('/login');
  return kind === 'live';
}
export async function redirectSignedInBrowser(): Promise<void> {
  const jar = await cookies();
  if (hasRefreshCookie(jar)) redirect('/dashboard');
}
