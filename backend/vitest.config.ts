import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'backend',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    globalSetup: ['test/globalSetup.ts'],
    // The first run may download the MongoDB binary mongodb-memory-server uses.
    hookTimeout: 120_000,
  },
});
