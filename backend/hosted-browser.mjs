import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { PUPPETEER_REVISIONS } from 'puppeteer-core';
const browsers = createRequire(import.meta.resolve('puppeteer-core'))('@puppeteer/browsers');
const options = {browser:'chrome', buildId:'159.0.8154.59', platform:'linux', cacheDir:fileURLToPath(new URL('../.browser-cache',import.meta.url))};
if (PUPPETEER_REVISIONS.chrome !== options.buildId) throw new Error('Browser pin mismatch');
if (process.argv[2] === '--path') {
  console.log(browsers.computeExecutablePath(options));
} else {
  if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('Linux x64 required');
  const executablePath = browsers.computeExecutablePath(options);
  if (process.argv.length === 2) {
    await browsers.install(options);
    if (!existsSync(executablePath)) throw new Error('Browser executable missing');
    console.log('Pinned Chrome installed:', executablePath);
  } else if (process.argv.length === 3 && process.argv[2] === '--smoke') {
    const result = spawnSync(process.execPath,['tests/pdf-engine-check.cjs'],{cwd:fileURLToPath(new URL('.',import.meta.url)),env:{...process.env,MEDCORE_CHROME_PATH:executablePath},stdio:'inherit',timeout:90000});
    if (result.error || result.status !== 0) throw new Error('Sandboxed PDF smoke failed');
  } else throw new Error('Invalid browser command');
}
