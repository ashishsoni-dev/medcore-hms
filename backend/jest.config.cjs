// Measure the entire compiled first-party application, including unloaded files.
// Generated Prisma client is the only excluded part of dist.
module.exports = {
  rootDir: __dirname,
  testEnvironment: 'node',
  roots: ['<rootDir>/tests', '<rootDir>/dist'],
  testMatch: ['<rootDir>/tests/*.test.cjs'],
  transform: {},
  testTimeout: 30000,
  coverageProvider: 'v8',
  collectCoverageFrom: ['dist/**/*.{js,cjs}', '!dist/generated/**'],
  coverageDirectory: '<rootDir>/coverage/jest',
  coverageThreshold: { global: { lines: 80, statements: 80, branches: 80, functions: 80 } },
  coverageReporters: ['html', 'text', 'json', 'json-summary'],
};
