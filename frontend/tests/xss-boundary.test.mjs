import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

// Guard first-party rendering boundaries against accidental introduction of a raw
// HTML input or rendering sink. This is static evidence, not an XSS penetration test.
function scan(directory, findings) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory);
    if (entry.isDirectory()) scan(path, findings);
    else if (/\.[cm]?[jt]sx?$/.test(entry.name)) {
      const source = readFileSync(path, 'utf8');
      if (/\b(?:dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML|createContextualFragment|DOMParser|srcDoc|contentEditable)\b|\bdocument\s*\.\s*write(?:ln)?\s*\(/.test(source)) findings.push(path.pathname);
    }
  }
}
test('first-party frontend does not introduce raw HTML input or rendering sinks', () => {
  const findings = [];
  for (const directory of ['app', 'components', 'constants', 'lib']) scan(new URL(`../${directory}/`, import.meta.url), findings);
  assert.deepEqual(findings, [], 'Review any HTML boundary and sanitize user HTML before introducing it');
});
