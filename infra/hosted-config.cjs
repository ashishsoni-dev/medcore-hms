'use strict';
const { isAbsolute } = require('node:path');
const { existsSync } = require('node:fs');

// Never propagate platform credentials or backend secrets to Next or build tools.
const systemNames = new Set(['PATH','HOME','USERPROFILE','APPDATA','LOCALAPPDATA','SYSTEMROOT','WINDIR','COMSPEC','PATHEXT','TEMP','TMP','TMPDIR','LANG','LC_ALL','TZ','XDG_CACHE_HOME','COREPACK_HOME','PNPM_HOME','CI','NUMBER_OF_PROCESSORS','SYSTEMDRIVE','HOMEDRIVE','HOMEPATH']);
function systemEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([key,value]) => systemNames.has(key.toUpperCase()) && typeof value === 'string'));
}
function invalid(name) { throw new Error(`Invalid hosted setting: ${name}`); }
function secret(env, name) {
  const value = env[name];
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value) || new Set(value.match(/../g)).size < 8) invalid(name);
  return value;
}
function urlOf(env, name) {
  try { return new URL(env[name]); } catch { return invalid(name); }
}
function hostedConfig(env, fileExists = existsSync) {
  if (env.MEDCORE_HOSTED_RUNTIME !== 'approved-demo') invalid('MEDCORE_HOSTED_RUNTIME');
  if (env.NEXT_PUBLIC_MEDCORE_LOCAL_DEMO === 'true' || (env.NODE_TLS_REJECT_UNAUTHORIZED && env.NODE_TLS_REJECT_UNAUTHORIZED !== '1')) invalid('transport');
  const origin = urlOf(env,'RENDER_EXTERNAL_URL');
  if (origin.origin !== env.RENDER_EXTERNAL_URL || origin.protocol !== 'https:' || origin.username || origin.password || origin.port || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.onrender\.com$/.test(origin.hostname)) invalid('RENDER_EXTERNAL_URL');
  const port = Number(env.PORT);
  if (!/^\d+$/.test(env.PORT || '') || !Number.isInteger(port) || port < 1024 || port > 65535 || [3000,3001,18012,18013,19099].includes(port)) invalid('PORT');
  if (env.AUTH_ALLOWED_ORIGIN && env.AUTH_ALLOWED_ORIGIN !== origin.origin) invalid('AUTH_ALLOWED_ORIGIN');
  const keys = ['MEDCORE_REVIEWER_KEY','AUTH_JWT_SECRET','AUTH_CHALLENGE_SECRET','AUTH_CSRF_SECRET','MEDCORE_CLINICAL_KEY'];
  const secrets = Object.fromEntries(keys.map(name => [name,secret(env,name)]));
  if (new Set(Object.values(secrets)).size !== keys.length) invalid('independent keys');
  const db = urlOf(env,'APP_DATABASE_URL');
  const ref = /^medcore_app\.([a-z0-9]{20})$/.exec(db.username)?.[1];
  const ca = db.searchParams.get('sslrootcert');
  if (db.protocol !== 'postgresql:' || !ref || !/^aws-[0-9]+-[a-z]{2}(?:-[a-z0-9]+)+-\d+\.pooler\.supabase\.com$/.test(db.hostname)
      || db.port !== '5432' || db.pathname !== '/postgres' || !db.password || db.hash
      || db.searchParams.get('sslmode') !== 'verify-full' || !ca || !isAbsolute(ca) || !fileExists(ca)
      || [...db.searchParams.keys()].sort().join(',') !== 'sslmode,sslrootcert') invalid('APP_DATABASE_URL');
  const redis = urlOf(env,'AUTH_REDIS_URL');
  if (redis.protocol !== 'rediss:' || !redis.hostname.endsWith('.aivencloud.com') || !redis.port || !redis.password || redis.search || redis.hash || !['','/','/0'].includes(redis.pathname)) invalid('AUTH_REDIS_URL');
  redis.pathname = '/0';
  if (env.MEDCORE_S3_ENDPOINT !== `https://${ref}.storage.supabase.co/storage/v1/s3` || env.MEDCORE_S3_BUCKET !== 'medcore-private') invalid('private storage target');
  if (!/^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/.test(env.MEDCORE_S3_REGION || '') || !/^[0-9a-f]{32}$/.test(env.MEDCORE_S3_ACCESS_KEY_ID || '') || !/^[!-~]{32,256}$/.test(env.MEDCORE_S3_SECRET_ACCESS_KEY || '')) invalid('private storage credentials');
  for (const name of ['BREVO_API_KEY','BREVO_FROM_EMAIL','BREVO_ALLOWED_RECIPIENTS']) if (!env[name]) invalid(name);
  // Native browser packaging and sandbox validation are a separate prerequisite.
  if (!env.MEDCORE_CHROME_PATH || !isAbsolute(env.MEDCORE_CHROME_PATH) || !fileExists(env.MEDCORE_CHROME_PATH)) invalid('MEDCORE_CHROME_PATH');
  const common = {...systemEnv(env), NODE_ENV:'production', NEXT_TELEMETRY_DISABLED:'1'};
  const frontendEnv = {...common, NEXT_PUBLIC_MEDCORE_HOSTED_DEMO:'true'};
  const backendEnv = {...common, MEDCORE_HOSTED_RUNTIME:'approved-demo', AUTH_ALLOWED_ORIGIN:origin.origin,
    APP_DATABASE_URL:env.APP_DATABASE_URL, AUTH_REDIS_URL:redis.href,
    AUTH_JWT_SECRET:secrets.AUTH_JWT_SECRET, AUTH_CHALLENGE_SECRET:secrets.AUTH_CHALLENGE_SECRET,
    AUTH_CSRF_SECRET:secrets.AUTH_CSRF_SECRET, MEDCORE_CLINICAL_KEY:secrets.MEDCORE_CLINICAL_KEY,
    MEDCORE_ATTACHMENT_PROVIDER:'s3', MEDCORE_S3_ENDPOINT:env.MEDCORE_S3_ENDPOINT, MEDCORE_S3_REGION:env.MEDCORE_S3_REGION,
    MEDCORE_S3_BUCKET:env.MEDCORE_S3_BUCKET, MEDCORE_S3_ACCESS_KEY_ID:env.MEDCORE_S3_ACCESS_KEY_ID,
    MEDCORE_S3_SECRET_ACCESS_KEY:env.MEDCORE_S3_SECRET_ACCESS_KEY, MEDCORE_CHROME_PATH:env.MEDCORE_CHROME_PATH,
    AUTH_EMAIL_PROVIDER:'brevo', AUTH_EXTERNAL_ACTIVATION:'approved-demo', AUTH_DEMO_MODE:'true',
    NOTIFICATION_EMAIL_PROVIDER:'brevo', NOTIFICATION_EXTERNAL_ACTIVATION:'approved-demo', NOTIFICATION_SMS_PROVIDER:'offline',
    NOTIFICATION_DEMO_MODE:'false', NOTIFICATION_BREVO_DEMO_FALLBACK:'true',
    BREVO_API_KEY:env.BREVO_API_KEY, BREVO_FROM_EMAIL:env.BREVO_FROM_EMAIL, BREVO_ALLOWED_RECIPIENTS:env.BREVO_ALLOWED_RECIPIENTS,
    PAYMENT_STRIPE_MODE:'offline', PAYMENT_RAZORPAY_MODE:'offline', PAYMENT_DEMO_MODE:'true', MEDCORE_API_DOCS:'false'};
  return {origin:origin.origin, port, reviewerKey:secrets.MEDCORE_REVIEWER_KEY, frontendEnv, backendEnv};
}
module.exports = {systemEnv, hostedConfig};
