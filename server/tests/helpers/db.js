// Database helpers for tests that need MongoDB.

// The in-memory replica set always listens on the loopback interface. Anything else (above all an
// Atlas mongodb+srv:// URI) means the harness is misconfigured, and the test must not run.
const IN_MEMORY_URI = /^mongodb:\/\/127\.0\.0\.1:\d+\//;

/** URI of the in-memory replica set started by globalSetup; refuses anything else. */
export function testDatabaseUri() {
  const uri = process.env.NEXORA_TEST_MONGODB_URI;
  if (!uri || !IN_MEMORY_URI.test(uri)) {
    throw new Error(
      'Refusing to run database tests: the in-memory replica set URI is not set. ' +
        'Run tests through `npm test`, which starts it.',
    );
  }
  return uri;
}

/** Each test file gets its own database so files can run in parallel without interfering. */
export function testDatabaseName(label) {
  return `nexora_test_${label}_${process.pid}`;
}
