// Developer test suite (written alongside the implementation). The independent QA suite has its
// own config in qa/ — see qa/README.md for why the two are kept apart.
/** @type {import('jest').Config} */
export default {
  displayName: 'developer',
  testEnvironment: 'node',
  roots: ['<rootDir>/tests'],
  testMatch: ['**/*.test.js'],
  transform: {}, // native ES modules, no Babel
  globalSetup: '<rootDir>/tests/setup/globalSetup.js',
  globalTeardown: '<rootDir>/tests/setup/globalTeardown.js',
  testTimeout: 20_000,
  clearMocks: true,
  restoreMocks: true,
};
