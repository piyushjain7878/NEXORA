// Independent QA suite. Separate from the developer suite (server/jest.config.js) so the two can
// be run, reported and owned separately — see qa/README.md.
/** @type {import('jest').Config} */
export default {
  displayName: 'qa',
  testEnvironment: 'node',
  roots: ['<rootDir>/tests'],
  testMatch: ['**/*.test.js'],
  transform: {}, // native ES modules, no Babel
  // Same in-memory replica set lifecycle as the developer suite; never Atlas.
  globalSetup: '<rootDir>/../tests/setup/globalSetup.js',
  globalTeardown: '<rootDir>/../tests/setup/globalTeardown.js',
  testTimeout: 30_000,
};
