// These payment fixtures contain only records, arrays, dates and primitives.
// Native structuredClone runs in the host realm in Jest's VM environment.
// Re-home the cloned fixture data, not application responses or assertions.
function cloneFixture(value) {
  const snapshot = structuredClone(value);
  if (typeof jest === 'undefined') return snapshot;
  const seen = new Map();
  function localCopy(input) {
    if (input === null || typeof input !== 'object') return input;
    if (seen.has(input)) return seen.get(input);
    if (Object.prototype.toString.call(input) === '[object Date]') {
      const date = new Date(input.getTime());
      seen.set(input, date);
      return date;
    }
    const array = Array.isArray(input);
    if (!array && Object.prototype.toString.call(input) !== '[object Object]') {
      throw new TypeError('Unsupported payment fixture type');
    }
    const result = array ? new Array(input.length) : {};
    seen.set(input, result);
    for (const [key, entry] of Object.entries(input)) {
      Object.defineProperty(result, key, {
        value: localCopy(entry), enumerable: true, writable: true, configurable: true,
      });
    }
    return result;
  }
  return localCopy(snapshot);
}
module.exports = { cloneFixture };
