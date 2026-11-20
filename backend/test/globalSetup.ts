import { MongoMemoryReplSet } from 'mongodb-memory-server';
import type { TestProject } from 'vitest/node';

/**
 * One in-memory MongoDB replica set for the whole backend test run. A replica set, not a standalone
 * server: sequence allocation runs inside transactions (implementation plan 0.3), which need one.
 * Each test file gets its own database on it (test/database.ts).
 */
export default async function setup(project: TestProject) {
  const replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    // Tests run on a fake clock (test/app.ts) whose dates are long past the real one, so a session's
    // TTL index (`absoluteExpiresAt`) would have MongoDB delete it every minute, in the middle of
    // whichever test is running (a 401, or an operator's login that does not work). The TTL index
    // itself is still built and checked (test/modelRegistry.test.ts); only the deleting is off.
    instanceOpts: [{ args: ['--setParameter', 'ttlMonitorEnabled=false'] }],
  });
  project.provide('mongoUri', replSet.getUri());
  return async () => {
    await replSet.stop();
  };
}

declare module 'vitest' {
  export interface ProvidedContext {
    mongoUri: string;
  }
}
