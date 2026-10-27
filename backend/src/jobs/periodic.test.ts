import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runPeriodically } from './periodic';

const logger = pino({ level: 'silent' });

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('runPeriodically', () => {
  it('runs at once, then the interval after each run ends, never overlapping', async () => {
    let finish: () => void = () => undefined;
    const task = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));

    const job = runPeriodically({ name: 'test', intervalMs: 1_000, logger }, task);
    expect(task).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(task).toHaveBeenCalledTimes(1); // still running

    finish();
    await vi.advanceTimersByTimeAsync(999);
    expect(task).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(task).toHaveBeenCalledTimes(2);

    finish();
    await job.stop();
  });

  it('logs a failed run and keeps going', async () => {
    const error = vi.spyOn(logger, 'error');
    const task = vi.fn().mockRejectedValueOnce(new Error('DGII down')).mockResolvedValue(undefined);

    const job = runPeriodically({ name: 'test', intervalMs: 1_000, logger }, task);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(task).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ job: 'test' }),
      'Background job failed',
    );
    await job.stop();
  });

  it('stops scheduling runs, waiting for the one in progress', async () => {
    let finish: () => void = () => undefined;
    const task = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const job = runPeriodically({ name: 'test', intervalMs: 1_000, logger }, task);

    let stopped = false;
    const stopping = job.stop().then(() => (stopped = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toBe(false);

    finish();
    await stopping;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(task).toHaveBeenCalledTimes(1);
  });
});
