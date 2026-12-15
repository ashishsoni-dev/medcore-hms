// The same assertions execute under either the original Node runner or Jest.
// Do not launch node:test inside Jest: register each body with the active runner.
if (typeof jest === 'undefined') {
  module.exports = require('node:test');
} else {
  const register = function (name, body) {
    if (typeof name !== 'string' || typeof body !== 'function' || arguments.length > 2) {
      throw new TypeError('Unsupported unit test registration');
    }
    globalThis.test(name, async () => {
      const spies = [];
      const context = { mock: { method(target, key, implementation) {
        const spy = jest.spyOn(target, key);
        spies.push(spy);
        return spy.mockImplementation(implementation);
      } } };
      try {
        await body(context);
      } finally {
        for (const spy of spies.reverse()) spy.mockRestore();
      }
    });
  };
  register.test = register;
  module.exports = register;
}
