// Keep live integration runs separate from the full-denominator unit report.
module.exports = {
  rootDir: __dirname,
  testEnvironment: 'node',
  roots: ['<rootDir>/tests', '<rootDir>/dist'],
  testMatch: ['<rootDir>/tests/*.integration.cjs'],
  transform: {},
  testTimeout: 180000,
  collectCoverage: false,
};
