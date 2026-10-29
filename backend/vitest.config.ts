import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'backend',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    globalSetup: ['test/globalSetup.ts'],
    // The first run may download the MongoDB binary mongodb-memory-server uses.
    hookTimeout: 120_000,
    // Most tests run against a real database, with real signing and password hashing, in parallel
    // with the rest of the suite: under that load the default 5 seconds fails slow, not broken, ones.
    testTimeout: 30_000,
  },
});
