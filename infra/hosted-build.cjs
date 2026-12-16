'use strict';
const { spawnSync } = require('node:child_process');
const { existsSync, writeFileSync, rmSync } = require('node:fs');
const { resolve, join } = require('node:path');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { systemEnv } = require('./hosted-config.cjs');
const root = resolve(__dirname, '..');
const marker = join(root,'frontend','.next','medcore-hosted-build');
function buildEnv(env) {
  return {...systemEnv(env), NODE_ENV:'production', NEXT_TELEMETRY_DISABLED:'1',
    NEXT_PUBLIC_MEDCORE_HOSTED_DEMO:'true', SCARF_ANALYTICS:'false', CHECKPOINT_DISABLE:'1',
    PRISMA_HIDE_UPDATE_MESSAGE:'1', PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD:'1', PUPPETEER_SKIP_DOWNLOAD:'true',
    DATABASE_URL:'postgresql://build:build@127.0.0.1:1/medcore'};
}
function run(args, env, capture = false) {
  // Only fixed argument arrays below, never environment or user-supplied command text.
  const win = process.platform === 'win32';
  const r = spawnSync(win ? 'pnpm.cmd' : 'pnpm',args,{cwd:root,env,shell:win,stdio:capture ? ['ignore','pipe','inherit'] : 'inherit',encoding:'utf8'});
  if (r.status !== 0 || r.error) throw new Error('Hosted build command failed');
  return r.stdout;
}
function build(localCheck) {
  for (const dir of [root, join(root,'frontend'),join(root,'backend')]) {
    for (const file of ['.env','.env.local','.env.production','.env.production.local'])
      if (existsSync(join(dir,file))) throw new Error('Refusing local environment files in hosted build');
  }
  rmSync(marker,{force:true});
  const env = buildEnv(process.env);
  const hash = () => createHash('sha256').update(readFileSync(join(root,'pnpm-lock.yaml'))).digest('hex');
  const original = hash();
  if (run(['--version'],env,true).trim() !== '9.15.9') throw new Error('Pinned pnpm required');
  if (!localCheck) run(['install','--frozen-lockfile','--prod=false'],env);
  run(['--filter','@medcore/backend','db:generate'],env);
  run(['build'],env);
  if (!localCheck) {
    if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('Hosted browser requires Linux x64');
    run(['--filter','@medcore/backend','exec','node','hosted-browser.mjs'],env);
    run(['--filter','@medcore/backend','exec','node','hosted-browser.mjs','--smoke'],env);
  }
  if (original !== hash()) throw new Error('Unexpected lockfile change');
  const id = readFileSync(join(root,'frontend','.next','BUILD_ID'),'utf8').trim();
  if (!id) throw new Error('Missing Next production build');
  writeFileSync(marker,id+'\n',{flag:'wx'});
  console.log('PASS: Hosted application build (no live database access)');
}
if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    if (args.length && (args.length !== 1 || args[0] !== '--local-check')) throw new Error('Invalid hosted build command');
    build(args.length === 1);
  } catch { console.error('HOSTED_BUILD_FAILED'); process.exitCode=1; }
}
module.exports = {buildEnv};
