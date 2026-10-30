'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * Runs one of the wizard's step-at-a-time operations (sending a test set, generating the
 * simulation): the API does one thing per call, so the page calls again and again, showing each
 * answer as it comes, until the answer says to stop. Pausing, or leaving the page, stops the loop
 * after the call in flight; what was done stays done, and running again continues from there.
 */
export function useStepLoop<T>({
  step,
  show,
  finished,
  waiting,
  pollIntervalMs,
}: {
  /** One call; `first` is the first of a run. */
  step: (first: boolean) => Promise<T>;
  show: (answer: T) => void;
  /** The answer says there is nothing more to do. */
  finished: (answer: T) => boolean;
  /** The answer says only DGII's verdicts are missing: the next call waits `pollIntervalMs`. */
  waiting: (answer: T) => boolean;
  pollIntervalMs: number;
}) {
  const stopped = useRef(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    stopped.current = false;
    return () => {
      stopped.current = true;
    };
  }, []);

  async function run() {
    stopped.current = false;
    setRunning(true);
    setError(null);
    try {
      for (let first = true; ; first = false) {
        const answer = await step(first);
        show(answer);
        if (stopped.current || finished(answer)) break;
        if (waiting(answer)) await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
        if (stopped.current) break;
      }
    } catch (err) {
      setError(err);
    } finally {
      setRunning(false);
    }
  }

  return {
    running,
    error,
    run: () => void run(),
    pause: () => {
      stopped.current = true;
    },
  };
}
