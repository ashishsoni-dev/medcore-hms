// Run inside each freshly built image with --network none. No database or credentials.
const assert = require('node:assert/strict');
const { existsSync, readFileSync, accessSync, constants, statSync } = require('node:fs');
const { join } = require('node:path');
const { createRequire } = require('node:module');
const { spawn, execFileSync } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const root = '/opt/medcore';

function common(kind) {
  assert.equal(process.platform, 'linux');
  assert.match(process.version, /^v24\./);
  assert.ok(process.getuid() > 0, 'Application must not run as root');
  assert.equal(process.cwd(), join(root, kind));
  for (const path of ['.env', 'backend/.env', 'backend/.env.auth', 'backend/.env.clinical',
    'infra/.env', 'frontend/.env', 'frontend/.env.local', 'frontend/.env.production',
    'frontend/.env.production.local', '.git', 'backend/prisma/initial.preview.sql']) {
    assert.equal(existsSync(join(root, path)), false, `Unexpected local state in image: ${path}`);
  }
  for (const name of ['DATABASE_URL','APP_DATABASE_URL','AUTH_JWT_SECRET','AUTH_CSRF_SECRET',
    'AUTH_CHALLENGE_SECRET','AUTH_REDIS_URL','MEDCORE_CLINICAL_KEY','AUTH_GOOGLE_CLIENT_SECRET',
    'STRIPE_SECRET_KEY','RAZORPAY_KEY_SECRET','RESEND_API_KEY','BREVO_API_KEY','TWILIO_AUTH_TOKEN']) {
    assert.equal(process.env[name], undefined, `Unexpected configured secret: ${name}`);
  }
  assert.equal(execFileSync('pnpm', ['--version'], { encoding: 'utf8', timeout: 15000 }).trim(), '9.15.9');
  return createRequire(join(root, kind, 'package.json'));
}

async function backend() {
  const req = common('backend');
  assert.equal(process.env.NODE_ENV, 'development');
  assert.equal(process.env.PAYMENT_STRIPE_MODE, 'offline');
  assert.equal(process.env.PAYMENT_RAZORPAY_MODE, 'offline');
  assert.equal(process.env.PAYMENT_DEMO_MODE, 'true');
  assert.equal(process.env.AUTH_EMAIL_PROVIDER, 'offline');
  assert.equal(process.env.NOTIFICATION_BREVO_DEMO_FALLBACK, 'false');
  assert.equal(process.env.NOTIFICATION_EMAIL_PROVIDER, 'offline');
  assert.equal(process.env.NOTIFICATION_SMS_PROVIDER, 'offline');
  assert.equal(process.env.NOTIFICATION_DEMO_MODE, 'true');
  for (const file of ['dist/main.js','dist/notifications/worker-main.js',
    'dist/notifications/delivery-main.js','prisma/demo-foundation.cjs',
    'prisma/demo-local-files.cjs','tests/pdf-engine-check.cjs']) {
    accessSync(join(process.cwd(), file), constants.R_OK);
  }
  const { readdirSync } = require('node:fs');
  assert.equal(readdirSync(join(process.cwd(),'prisma/migrations'), {withFileTypes:true}).filter(d => d.isDirectory()).length, 9);
  assert.equal(typeof req('./dist/database/client.js').createDatabaseClient, 'function');
  assert.equal(typeof req('./dist/auth/auth-runtime.js').createAuthRuntime, 'function');
  const bcrypt = req('bcrypt');
  const input = 'Fictional image smoke only';
  const hash = await bcrypt.hash(input, 12);
  assert.ok(await bcrypt.compare(input, hash));
  assert.equal(await bcrypt.compare('Wrong value', hash), false);
  assert.equal(JSON.parse(readFileSync(join(process.cwd(),'node_modules/puppeteer-core/package.json'),'utf8')).version, '26.1.0');
  assert.equal(typeof (await req('./dist/documents/puppeteer-loader.cjs').loadPuppeteer()).launch, 'function');
  assert.equal(req('./dist/prescriptions/prescription-pdf.js').chromePath(), '/usr/bin/chromium');
  const browser = execFileSync('/usr/bin/chromium', ['--version'], {encoding:'utf8',timeout:15000}).trim();
  assert.match(browser, /Chromium\s+\d+/i);
  const sandbox = statSync('/usr/lib/chromium/chrome-sandbox');
  assert.equal(sandbox.uid, 0);
  assert.ok(sandbox.mode & 0o4000, 'Chromium sandbox helper missing setuid bit');
  accessSync(process.env.MEDCORE_ATTACHMENT_DIR, constants.R_OK | constants.W_OK | constants.X_OK);
  console.log(`PASS backend image: Node 24, pnpm 9.15.9, restricted user, native bcrypt, Prisma, compiled API/workers, Chromium and sandbox helper installed (${browser})`);
  console.log('Chromium PDF execution is a separate runtime gate; installation alone is not a successful PDF test.');
}

async function frontend() {
  const req = common('frontend');
  assert.equal(process.env.NODE_ENV, 'production');
  assert.equal(process.env.NEXT_PUBLIC_MEDCORE_LOCAL_DEMO, 'true');
  accessSync(join(process.cwd(), '.next/BUILD_ID'), constants.R_OK);
  accessSync(join(process.cwd(), '.next/cache'), constants.W_OK);
  const server = spawn(process.execPath, [req.resolve('next/dist/bin/next'), 'start', '--hostname', '127.0.0.1','--port','3000'], {stdio:['ignore','ignore','inherit']});
  const exit = new Promise(resolve => server.once('close', resolve));
  let spawnError;
  server.on('error', error => { spawnError = error; });
  const origin = 'http://127.0.0.1:3000';
  const read = path => fetch(origin + path, {redirect:'manual',signal:AbortSignal.timeout(5000)});
  try {
    let ready = false;
    for (let i = 0; i < 45; i++) {
      if (spawnError || server.exitCode !== null || server.signalCode !== null) throw new Error('Next server exited during startup');
      try {
        const response = await read('/');
        ready = response.status === 200;
        await response.arrayBuffer();
        if (ready) break;
      } catch { /* bounded startup wait */ }
      await sleep(1000);
    }
    assert.ok(ready, 'Offline Next server did not become ready');
    let stylesheet;
    for (const [path,title] of [['/','MedCore HMS'],['/login','Sign in | MedCore HMS'],['/register','Patient registration | MedCore HMS']]) {
      const response = await read(path);
      assert.equal(response.status, 200, path);
      assert.equal(response.headers.get('x-frame-options'), 'DENY');
      const html = await response.text();
      assert.ok(html.includes(title), `Expected page title missing: ${path}`);
      if (path === '/') stylesheet = html.match(/href="(\/_next\/static\/[^"?]+\.css)"/)?.[1];
    }
    assert.ok(stylesheet, 'Local built stylesheet missing');
    const css = await read(stylesheet);
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type') ?? '', /text\/css/);
    assert.ok((await css.arrayBuffer()).byteLength > 100);
    console.log('PASS frontend image: production Next server, public homepage, login, registration, security header and local CSS served with no network');
  } finally {
    if (server.exitCode === null && server.signalCode === null) server.kill('SIGTERM');
    const stopped = await Promise.race([exit.then(() => true), sleep(5000, false, {ref:false})]);
    if (!stopped) { server.kill('SIGKILL'); await exit; }
  }
}

const kind = process.argv[2];
if (process.argv.length !== 3 || !['backend','frontend'].includes(kind)) throw new Error('Specify backend or frontend');
(kind === 'backend' ? backend() : frontend()).catch(error => {
  console.error('OFFLINE IMAGE SMOKE FAILED:', error.message);
  process.exitCode = 1;
});
