// Installed only in the disposable Playwright browser context. Observe the
// real Fetch Response before the app can replace its document. Never intercept
// transport, bypass CORS, synthesize a response, or record any credential.
export function installAuthResponseObserver({ frontend, api, accounts }) {
  if (window.location.origin !== frontend || window !== window.top) return;
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const response = await nativeFetch(...args);
    const [input, init] = args;
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const path = response.url === `${api}/auth/login` ? '/auth/login' :
      response.url === `${api}/auth/logout` ? '/auth/logout' : null;
    if (method !== 'POST' || !path) return response;
    let receipt = { path, status: response.status, invalid: true };
    try {
      const payload = await response.clone().json();
      const success = payload?.success === true;
      if (path === '/auth/login') {
        const session = payload?.data?.session;
        const user = session?.user;
        receipt = {
          path, status: response.status, success,
          authenticated: payload?.data?.status === 'AUTHENTICATED',
          accountMatches: accounts.filter(a => a.id === user?.id && a.role === user?.role && a.hospitalId === user?.hospitalId).map(a => a.role),
          noRefreshToken: !!session && typeof session === 'object' && !('refreshToken' in session),
        };
      } else {
        receipt = { path, status: response.status, success, accepted: payload?.data?.accepted === true };
      }
    } catch { /* An invalid receipt fails the test; never alter the application response. */ }
    try { await window.__medcoreTestAuthReceipt(receipt); } catch { /* Missing receipt fails the test. */ }
    return response;
  };
}
