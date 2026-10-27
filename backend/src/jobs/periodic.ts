import type { Logger } from '../lib/logger';

export interface PeriodicJobOptions {
  /** Names the job in the log. */
  name: string;
  /** The pause between the end of one run and the start of the next. */
  intervalMs: number;
  logger: Logger;
}

export interface PeriodicJob {
  /** Stops scheduling runs and waits for the one in progress, if any. */
  stop(): Promise<void>;
}

/**
 * Runs `task` now, and again `intervalMs` after each run ends: runs never overlap, and a failed run
 * is logged and does not stop the next. In-process only: a job that must not run twice at once
 * across API instances claims its work atomically (transmission's polling does).
 */
export function runPeriodically(
  { name, intervalMs, logger }: PeriodicJobOptions,
  task: () => Promise<unknown>,
): PeriodicJob {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;

  const run = () => {
    running = task()
      .then(
        () => undefined,
        (err: unknown) => logger.error({ err, job: name }, 'Background job failed'),
      )
      .finally(() => {
        running = undefined;
        if (!stopped) timer = setTimeout(run, intervalMs);
      });
  };
  run();

  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}
