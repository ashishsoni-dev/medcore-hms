const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const directory = path.join(root, 'coverage', 'jest');
const read = name => JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8'));
const results = read('test-results.json');
const expectedTests = 487;
const expectedSuites = 64;
assert.equal(results.success, true, 'Jest did not succeed');
assert.equal(results.numTotalTests, expectedTests);
assert.equal(results.numPassedTests, expectedTests);
assert.equal(results.numTotalTestSuites, expectedSuites);
assert.equal(results.numPassedTestSuites, expectedSuites);
assert.equal(results.numFailedTests, 0);
assert.equal(results.numPendingTests, 0);
assert.equal(results.numTodoTests, 0);
const canonical = value => process.platform === 'win32'
  ? path.resolve(value).toLowerCase() : path.resolve(value);
const covered = new Set(Object.keys(read('coverage-final.json')).map(canonical));
function list(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return list(file);
    return /\.(?:js|cjs)$/.test(entry.name) ? [file] : [];
  });
}
const dist = path.join(root, 'dist');
const generated = canonical(path.join(dist, 'generated')) + path.sep;
const expected = list(dist).filter(file => !canonical(file).startsWith(generated));
assert.ok(expected.length > 0, 'Missing compiled application');
const missing = expected.filter(file => !covered.has(canonical(file)));
assert.equal(missing.length, 0, `Missing coverage files: ${missing.map(file => path.relative(root, file)).join(', ')}`);
const summary = read('coverage-summary.json').total;
for (const metric of ['lines', 'statements', 'branches', 'functions']) {
  const { pct, total, covered: count } = summary[metric];
  assert.ok(Number.isFinite(pct) && total > 0 && count <= total);
  assert.ok(pct >= 80 && count / total >= 0.8, `${metric} coverage below 80%`);
  console.log(`${metric}: ${pct}% (${count}/${total})`);
}
assert.ok(fs.existsSync(path.join(directory, 'index.html')), 'Missing HTML report');
console.log(`Jest verified ${expectedTests} tests across ${expectedSuites} suites; coverage includes ${expected.length} compiled application files.`);
console.log('STEP 4.2e JEST COVERAGE GATE PASSED');
