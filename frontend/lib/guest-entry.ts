/** Cookie presence is a routing hint only; the backend verifies every session. */
type CookiePresence = { has(name: string): boolean };

export function hasRefreshCookie(cookies: CookiePresence): boolean {
  return (
    cookies.has('medcore_refresh') || cookies.has('__Host-medcore_refresh')
  );
}
