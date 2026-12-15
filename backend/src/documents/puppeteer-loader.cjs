/* global module:readonly */
// Keep native dynamic import: the CommonJS TypeScript compiler rewrites import().
// Puppeteer 25+ is ESM-only. This fixed local asset is copied by Nest CLI.
async function loadPuppeteer() {
  return (await import('puppeteer-core')).default;
}
module.exports = { loadPuppeteer };
