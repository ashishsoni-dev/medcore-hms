const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');

async function main() {
  const cliPath = require.resolve('@nestjs/cli/package.json');
  const cli = createRequire(cliPath);
  assert.equal(require(cliPath).version, '11.0.24');
  const globPath = cli.resolve('glob/package.json');
  assert.equal(require(globPath).version, '14.0.6');
  const globRequire = createRequire(globPath);
  assert.equal(globRequire('minimatch/package.json').version, '11.0.10');
  const glob = cli('glob');
  const dir = mkdtempSync(join(tmpdir(), 'medcore-glob-'));
  try {
    mkdirSync(join(dir, 'nested'));
    writeFileSync(join(dir, 'entry.ts'), '');
    writeFileSync(join(dir, 'nested', 'ignored.ts'), '');
    writeFileSync(join(dir, 'other.txt'), '');
    const options = { cwd: dir, ignore: 'nested/**', nodir: true };
    assert.deepEqual(glob.sync('**/*.ts', options), ['entry.ts']);
    assert.deepEqual(await glob.glob('**/*.ts', options), ['entry.ts']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  console.log('STEP 4.1h NEST CLI DEPENDENCY SMOKE PASSED');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
