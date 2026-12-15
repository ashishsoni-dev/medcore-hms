import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkspaceReads } from '../lib/workspace-reads.ts';
import nextConfig from '../next.config.mjs';
import { hasRefreshCookie } from '../lib/guest-entry.ts';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import {
  createWorkspaceLifecycle,
  reconcileWorkspaceUser,
  setWorkspaceShield,
  workspaceScopeKey,
} from '../lib/workspace-lifecycle.ts';

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

test('overlapping same-page checks share one unfinished server read, including Strict Mode setup', async () => {
  const reads = createWorkspaceReads();
  const result = deferred();
  let count = 0;
  const read = () => {
    count++;
    return result.promise;
  };
  const first = reads.run('/dashboard', read);
  const second = reads.run('/dashboard', read);
  assert.equal(first, second);
  await Promise.resolve();
  assert.equal(count, 1);
  result.resolve('verified');
  assert.deepEqual(await Promise.all([first, second]), [
    'verified',
    'verified',
  ]);
});

test('completed authorization is never cached, even for immediately repeated navigation', async () => {
  const reads = createWorkspaceReads();
  let count = 0;
  const read = async () => ++count;
  assert.equal(await reads.run('/hospitals', read), 1);
  assert.equal(await reads.run('/hospitals', read), 2);
});

test('different destinations never share their authorization reads', async () => {
  const reads = createWorkspaceReads();
  const first = deferred();
  const a = reads.run('/dashboard', () => first.promise);
  const b = reads.run('/hospitals', async () => 'hospital');
  assert.notEqual(a, b);
  assert.equal(await b, 'hospital');
  first.resolve('dashboard');
  assert.equal(await a, 'dashboard');
});

test('returning to an earlier destination cannot join its abandoned read', async () => {
  const reads = createWorkspaceReads();
  const old = deferred();
  const first = reads.run('/dashboard', () => old.promise);
  await reads.run('/hospitals', async () => 'hospital');
  assert.equal(await reads.run('/dashboard', async () => 'fresh'), 'fresh');
  old.resolve('obsolete');
  await first;
});

test('visibility, session-change or logout invalidation prevents reuse and an older completion cannot evict the new read', async () => {
  const reads = createWorkspaceReads();
  const old = deferred(),
    fresh = deferred();
  const first = reads.run('/dashboard', () => old.promise);
  reads.invalidate();
  const second = reads.run('/dashboard', () => fresh.promise);
  assert.notEqual(first, second);
  old.resolve('obsolete');
  assert.equal(await first, 'obsolete');
  assert.equal(
    reads.run('/dashboard', async () => 'must not run'),
    second,
  );
  fresh.resolve('new');
  assert.equal(await second, 'new');
  assert.equal(
    await reads.run('/dashboard', async () => 'revalidated'),
    'revalidated',
  );
});

test('a failed read is not cached, replayed or retried automatically; explicit retry is fresh', async () => {
  const reads = createWorkspaceReads();
  let count = 0;
  const failure = new Error('fictional network failure');
  const read = async () => {
    count++;
    throw failure;
  };
  const first = reads.run('/dashboard', read);
  const second = reads.run('/dashboard', read);
  await Promise.all([
    assert.rejects(first, failure),
    assert.rejects(second, failure),
  ]);
  assert.equal(count, 1);
  await assert.rejects(reads.run('/dashboard', read), failure);
  assert.equal(count, 2);
  assert.equal(await reads.run('/dashboard', async () => 'ok'), 'ok');
});

test('synchronous client initialization failure also releases the pending slot', async () => {
  const reads = createWorkspaceReads();
  await assert.rejects(
    reads.run('/dashboard', () => {
      throw new Error('unsupported');
    }),
    /unsupported/,
  );
  assert.equal(await reads.run('/dashboard', async () => 'ok'), 'ok');
});

test('compiled development entry retention is bounded without enabling a shared data cache', () => {
  assert.deepEqual(nextConfig.onDemandEntries, {
    maxInactiveAge: 300000,
    pagesBufferLength: 8,
  });
  assert.deepEqual(Object.keys(nextConfig).sort(), [
    'devIndicators',
    'headers',
    'onDemandEntries',
    'poweredByHeader',
  ]);
});

test('every frontend route receives anti-framing, MIME and referrer protections', async () => {
  const rules = await nextConfig.headers();
  assert.equal(rules.length, 1);
  assert.equal(rules[0].source, '/:path*');
  const headers = Object.fromEntries(
    rules[0].headers.map(({ key, value }) => [key.toLowerCase(), value]),
  );
  assert.equal(Object.keys(headers).length, rules[0].headers.length);
  assert.equal(headers['x-frame-options'], 'DENY');
  assert.equal(headers['x-content-type-options'], 'nosniff');
  assert.equal(headers['referrer-policy'], 'no-referrer');
  assert.equal(headers['permissions-policy'], 'camera=(), microphone=(), geolocation=()');
  assert.equal(
    headers['content-security-policy'],
    "frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
  );
  assert.equal(nextConfig.poweredByHeader, false);
});

test('baseline browser headers do not force loopback HTTPS or block existing offline resources and optional provider frames', async () => {
  const [rule] = await nextConfig.headers();
  const headers = new Map(rule.headers.map(({ key, value }) => [key.toLowerCase(), value]));
  const csp = headers.get('content-security-policy');
  assert.ok(csp);
  assert.doesNotMatch(csp, /(?:^|;\s*)(?:default-src|script-src|style-src|connect-src|frame-src|child-src|upgrade-insecure-requests)\b/);
  assert.equal(headers.has('strict-transport-security'), false);
  assert.equal(headers.has('cross-origin-opener-policy'), false);
  assert.equal(headers.has('cross-origin-embedder-policy'), false);
});

// Exercise the same lifecycle controller used by the mounted workspace.
function lifecycleHarness() {
  const requests = [];
  const events = [];
  const draft = { department: 'Fictional Cardiology', fee: '625.75' };
  let visible = true;
  let state = null;
  let covered = false;
  let mountedDraft = null;
  const lifecycle = createWorkspaceLifecycle(
    '/hospital-admin',
    createWorkspaceReads(),
    {
      visible: () => visible,
      read: () => {
        const request = deferred();
        requests.push(request);
        return request.promise;
      },
      checking: (preserve) => {
        events.push(['checking', preserve]);
        if (!preserve) {
          state = null;
          mountedDraft = null;
        }
      },
      cover: (discard) => {
        events.push(['cover', discard]);
        covered = true;
        if (discard) {
          state = null;
          mountedDraft = null;
        }
      },
      verified: (result) => {
        events.push(['verified', result]);
        state = result;
        mountedDraft ??= draft;
      },
      failed: (error) => {
        events.push(['failed', error]);
        state = null;
        mountedDraft = null;
      },
      settled: () => {
        events.push(['settled']);
        covered = false;
      },
    },
  );
  return {
    lifecycle,
    requests,
    events,
    draft,
    get state() {
      return state;
    },
    get covered() {
      return covered;
    },
    get mountedDraft() {
      return mountedDraft;
    },
    hide() {
      visible = false;
      lifecycle.hide();
    },
    resume() {
      visible = true;
      return lifecycle.resume();
    },
    async start() {
      const pending = lifecycle.start();
      await Promise.resolve();
      requests.at(-1).resolve('verified-profile');
      await pending;
    },
  };
}

test('ordinary Chrome tab switches conceal without discarding the mounted draft, then revalidate before revealing', async () => {
  const h = lifecycleHarness();
  await h.start();
  assert.equal(h.mountedDraft, h.draft);
  h.hide();
  assert.equal(h.covered, true);
  assert.equal(h.mountedDraft, h.draft);
  await h.lifecycle.periodic();
  assert.equal(h.requests.length, 1);
  const pending = h.resume();
  await Promise.resolve();
  assert.equal(h.requests.length, 2);
  assert.equal(h.covered, true);
  assert.equal(h.mountedDraft, h.draft);
  h.requests[1].resolve('verified-again');
  await pending;
  assert.equal(h.state, 'verified-again');
  assert.equal(h.covered, false);
  assert.equal(h.mountedDraft, h.draft);
  assert.deepEqual(h.events.slice(-2), [
    ['verified', 'verified-again'],
    ['settled'],
  ]);
});

test('an abandoned read cannot reveal a hidden tab or overwrite a newer resume result', async () => {
  const h = lifecycleHarness();
  await h.start();
  const previous = h.lifecycle.periodic();
  await Promise.resolve();
  h.hide();
  const next = h.resume();
  await Promise.resolve();
  assert.equal(h.requests.length, 3);
  h.requests[1].resolve('obsolete');
  await previous;
  assert.equal(h.covered, true);
  assert.equal(h.state, 'verified-profile');
  h.requests[2].resolve('fresh');
  await next;
  assert.equal(h.covered, false);
  assert.equal(h.state, 'fresh');
});

test('failed resume or periodic authorization discards all protected state before settling', async () => {
  for (const returning of [true, false]) {
    const h = lifecycleHarness();
    await h.start();
    if (returning) h.hide();
    const check = returning ? h.resume() : h.lifecycle.periodic();
    await Promise.resolve();
    const error = new Error('authorization unavailable');
    h.requests[1].reject(error);
    await check;
    assert.equal(h.state, null);
    assert.equal(h.mountedDraft, null);
    assert.equal(h.covered, false);
    assert.deepEqual(h.events.slice(-2), [['failed', error], ['settled']]);
  }
});

test('cross-tab session changes discard drafts even while hidden and require a new server read', async () => {
  const h = lifecycleHarness();
  await h.start();
  h.hide();
  await h.lifecycle.sessionChanged();
  assert.equal(h.state, null);
  assert.equal(h.mountedDraft, null);
  assert.equal(h.covered, true);
  assert.equal(h.requests.length, 1);
  const pending = h.resume();
  await Promise.resolve();
  h.requests[1].resolve('new-session');
  await pending;
  assert.equal(h.state, 'new-session');
  assert.equal(h.covered, false);
});

test('real page departure and back-forward-cache restoration never preserve the old draft', async () => {
  const h = lifecycleHarness();
  await h.start();
  h.lifecycle.pageHide();
  assert.equal(h.state, null);
  assert.equal(h.mountedDraft, null);
  assert.equal(h.covered, true);
  const pending = h.lifecycle.restore();
  await Promise.resolve();
  assert.equal(h.requests.length, 2);
  assert.equal(h.covered, true);
  h.requests[1].resolve('restored-session');
  await pending;
  assert.equal(h.state, 'restored-session');
  assert.equal(h.covered, false);
});

test('stopping the lifecycle on logout/unmount makes late reads and later events inert', async () => {
  const h = lifecycleHarness();
  await h.start();
  const pending = h.lifecycle.periodic();
  await Promise.resolve();
  h.lifecycle.stop();
  const events = h.events.slice();
  h.requests[1].resolve('late');
  await pending;
  h.lifecycle.hide();
  await h.lifecycle.resume();
  await h.lifecycle.sessionChanged();
  assert.deepEqual(h.events, events);
  assert.equal(h.requests.length, 2);
});

test('the mounted subtree key changes for account, role, tenant, patient, doctor or permission changes, not permission ordering', () => {
  const user = {
    id: 'user-a',
    hospitalId: 'hospital-a',
    role: 'HOSPITAL_ADMIN',
    permissions: ['read', 'write'],
    name: 'Fictional User',
  };
  const key = workspaceScopeKey(user);
  assert.equal(
    workspaceScopeKey({
      ...user,
      permissions: ['write', 'read', 'read'],
      name: 'Edited name',
    }),
    key,
  );
  for (const change of [
    { id: 'user-b' },
    { hospitalId: 'hospital-b' },
    { role: 'DOCTOR' },
    { patientId: 'patient' },
    { doctorId: 'doctor' },
    { permissions: ['read'] },
  ]) {
    assert.notEqual(workspaceScopeKey({ ...user, ...change }), key);
  }
});

test('the session veil is a root-level, identity-free overlay and is released after React commit', () => {
  const events = [];
  const root = {
    toggleAttribute: (name, active) => events.push([name, active]),
  };
  setWorkspaceShield(root, true);
  setWorkspaceShield(root, false);
  assert.deepEqual(events, [
    ['data-medcore-session-check', true],
    ['data-medcore-session-check', false],
  ]);
  const layout = readFileSync(
    new URL('../app/layout.tsx', import.meta.url),
    'utf8',
  );
  const styles = readFileSync(
    new URL('../app/globals.css', import.meta.url),
    'utf8',
  );
  const workspace = readFileSync(
    new URL('../components/auth/authenticated-workspace.tsx', import.meta.url),
    'utf8',
  );
  assert.match(layout, /id="medcore-session-veil"/);
  assert.match(styles, /body > :not\(#medcore-session-veil\)\s*\{/);
  assert.match(styles, /visibility: hidden !important/);
  assert.match(styles, /pointer-events: none !important/);
  assert.match(
    workspace,
    /useLayoutEffect\(\(\) => \{\s*setWorkspaceShield\(document\.documentElement, shield\.active\)/,
  );
  assert.match(workspace, /setShield\(\{ active: false \}\)/);
  assert.match(
    workspace,
    /key=\{`\$\{scopeEpoch\}:\$\{workspaceScopeKey\(user\)\}`\}/,
  );
});

test('all scoped styles are loaded once through the root stylesheet before any route renders', () => {
  const base = new URL('../app/', import.meta.url);
  const layout = readFileSync(new URL('layout.tsx', base), 'utf8');
  const css = readFileSync(new URL('globals.css', base), 'utf8');
  assert.match(layout, /import ['"]\.\/globals\.css['"]/);
  const stylesheets = [
    'homepage.css',
    '(auth)/auth.css',
    ...[
      'clinical.css',
      'services.css',
      'care.css',
      'billing.css',
      'analytics.css',
      'portal.css',
      'administration.css',
      'dashboard/dashboard.css',
    ].map((file) => `(dashboard)/${file}`),
  ];
  for (const stylesheet of stylesheets) {
    const statement = `@import './${stylesheet}';`;
    assert.equal(css.split(statement).length, 2);
    assert.ok(css.indexOf(statement) < css.indexOf('@theme'));
    assert.ok(readFileSync(new URL(stylesheet, base), 'utf8').length > 0);
  }
  assert.ok(css.indexOf('clinical.css') < css.indexOf('services.css'));
  assert.ok(css.indexOf('services.css') < css.indexOf('billing.css'));
  for (const file of readdirSync(base, { recursive: true }).filter(
    (file) => file.endsWith('.tsx') && file !== 'layout.tsx',
  )) {
    assert.doesNotMatch(
      readFileSync(new URL(file.replaceAll('\\', '/'), base), 'utf8'),
      /import\s+['"][^'"]+\.css['"]/,
    );
  }
});

test('Next route loading and the first session check render the same identity-free fallback', () => {
  const route = readFileSync(
    new URL('../app/(dashboard)/loading.tsx', import.meta.url),
    'utf8',
  );
  const workspace = readFileSync(
    new URL('../components/auth/authenticated-workspace.tsx', import.meta.url),
    'utf8',
  );
  const fallback = readFileSync(
    new URL('../components/shared/workspace-loading.tsx', import.meta.url),
    'utf8',
  );
  assert.match(route, /return <WorkspaceLoading\s*\/>/);
  assert.match(workspace, /return <WorkspaceLoading\s*\/>/);
  assert.match(fallback, /lg:pl-60/);
  assert.match(fallback, /sticky top-0 z-20 flex min-h-16/);
  assert.match(fallback, /aria-live="polite"/);
  assert.doesNotMatch(
    fallback,
    /authClient|CurrentUser|navigationFor|useEffect|setTimeout/,
  );
});

test('navigation feedback follows Next pending state and cannot block interactions', () => {
  const indicator = readFileSync(
    new URL('../components/shared/navigation-pending.tsx', import.meta.url),
    'utf8',
  );
  const css = readFileSync(
    new URL('../app/globals.css', import.meta.url),
    'utf8',
  );
  assert.match(
    indicator,
    /pending\s*&&\s*\(?\s*<span\s+role="status"\s+data-medcore-navigation-pending=""/,
  );
  assert.doesNotMatch(indicator, /setTimeout|setInterval/);
  assert.match(
    css,
    /body:has\(\[data-medcore-navigation-pending\]\)::after\s*\{[^}]*pointer-events: none;/,
  );
});

test('administration refreshes clear superseded results before paint and keep asynchronous scoped reads', () => {
  const base = new URL('../components/administration/', import.meta.url);
  for (const file of [
    'hospital-directory.tsx',
    'hospital-administrators.tsx',
    'department-directory.tsx',
    'hospital-admin-live.tsx',
  ]) {
    const source = readFileSync(new URL(file, base), 'utf8');
    assert.match(
      source,
      /useLayoutEffect\(\(\)\s*=>\s*\{[\s\S]*?set(?:Result|Hospital)\(null\);\s*setError\(''\);[\s\S]*?directoryReads\s*\.\s*run\(/,
      file,
    );
    assert.match(source, /<LoadingState\b/, file);
  }
});

test('guest entry recognizes only the documented refresh cookies as a routing hint', () => {
  assert.equal(hasRefreshCookie(new Set()), false);
  for (const name of ['medcore_refresh', '__Host-medcore_refresh']) {
    assert.equal(hasRefreshCookie(new Set([name])), true);
  }
  for (const name of [
    'medcore_flow',
    '__Host-medcore_flow',
    'medcore_google',
    'other',
  ]) {
    assert.equal(hasRefreshCookie(new Set([name])), false);
  }
});

test('guest entry uses a relative page redirect without redirect middleware or session-dependent prefetch', () => {
  const frontend = new URL('../', import.meta.url);
  const read = (path) => readFileSync(new URL(path, frontend), 'utf8');
  assert.equal(existsSync(new URL('middleware.ts', frontend)), false);
  assert.match(
    read('lib/workspace-gate.ts'),
    /if\s*\(hasRefreshCookie\(jar\)\)\s*redirect\(['"]\/dashboard['"]\)/,
  );
  assert.match(
    read('components/auth/authenticated-workspace.tsx'),
    /await client\.dashboard\(true\)/,
  );
  assert.match(
    read('components/public/public-homepage.tsx'),
    /href=\{register \? ['"]\/register['"] : ['"]\/login['"]\}\s+prefetch=\{false\}/,
  );
  assert.match(read('app/(dashboard)/loading.tsx'), /<WorkspaceLoading\s*\/>/);
});

test('guest entry loading is standalone and full auth layouts render only after page checks', () => {
  const auth = new URL('../app/(auth)/', import.meta.url);
  const read = (path) => readFileSync(new URL(path, auth), 'utf8');
  const layout = read('layout.tsx');
  assert.match(layout, /return children;/);
  assert.doesNotMatch(layout, /<AuthLayout\b|auth-layout['"]/);
  const loading = read('loading.tsx');
  assert.match(loading, /<main\s+className="[^"\n]*min-h-dvh/);
  assert.match(loading, /role="status"/);
  assert.match(loading, /aria-live="polite"/);
  assert.doesNotMatch(
    loading,
    /<AuthLayout\b|<LoginForm\b|<RegisterForm\b|auth-panel|authClient/,
  );
  for (const [path, form] of [
    ['login', 'LoginForm'],
    ['register', 'RegisterForm'],
    ['password-recovery', 'RecoveryForm'],
    ['verify', 'VerificationForm'],
  ]) {
    const page = read(`${path}/page.tsx`);
    assert.match(
      page,
      new RegExp(`<AuthLayout>\\s*<${form}\\b[\\s\\S]*?\\/>\\s*</AuthLayout>`),
      path,
    );
    if (path === 'login' || path === 'register') {
      const guard = page.indexOf('await redirectSignedInBrowser()');
      assert.ok(guard >= 0 && guard < page.indexOf('<AuthLayout>'), path);
    } else {
      assert.doesNotMatch(page, /redirectSignedInBrowser/);
    }
  }
});

test('successful same-profile revalidation retains the exact mounted panel dependency across repeated tab returns', () => {
  const user = {
    id: 'user-a',
    hospitalId: 'hospital-a',
    role: 'HOSPITAL_ADMIN',
    name: 'Fictional Account',
    email: 'account@example.invalid',
    active: true,
    emailVerified: true,
    phoneVerified: false,
    permissions: ['read', 'write'],
  };
  let draft = { name: 'Unsubmitted ward', fee: '1500.00' };
  const originalDraft = draft;
  let previous = user;
  let reloads = 0;
  for (let i = 0; i < 20; i++) {
    const next = reconcileWorkspaceUser(previous, {
      ...user,
      permissions: ['write', 'read'],
    });
    // Model the resource panel effect that clears its form on a changed user prop.
    if (next !== previous) {
      reloads++;
      draft = { name: '', fee: '' };
    }
    previous = next;
  }
  assert.equal(previous, user);
  assert.equal(reloads, 0);
  assert.equal(draft, originalDraft);
  for (const patch of [
    { id: 'different' },
    { hospitalId: 'different' },
    { role: 'NURSE' },
    { doctorId: 'different' },
    { patientId: 'different' },
    { permissions: ['read'] },
    { active: false },
    { name: 'Changed' },
    { email: 'changed@example.invalid' },
    { phoneVerified: true },
    { emailVerified: false },
  ]) {
    const next = { ...user, ...patch };
    assert.equal(reconcileWorkspaceUser(user, next), next);
  }
  assert.equal(reconcileWorkspaceUser(undefined, user), user);
  const workspace = readFileSync(
    new URL('../components/auth/authenticated-workspace.tsx', import.meta.url),
    'utf8',
  );
  assert.match(
    workspace,
    /user: reconcileWorkspaceUser\(\s*previous\?\.path === path \? previous\.user : undefined,\s*result\.user/,
  );
});
