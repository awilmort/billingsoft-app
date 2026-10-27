import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { connectWithRetry } from './mongo';

const logger = pino({ level: 'silent' });

describe('connectWithRetry', () => {
  it('returns as soon as a connection attempt succeeds', async () => {
    const connect = vi.fn().mockResolvedValue(undefined);
    const wait = vi.fn().mockResolvedValue(undefined);

    await connectWithRetry(connect, { attempts: 3, baseDelayMs: 100, logger, wait });

    expect(connect).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
  });

  it('retries with exponential backoff until an attempt succeeds', async () => {
    const connect = vi
      .fn()
      .mockRejectedValueOnce(new Error('down'))
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue(undefined);
    const wait = vi.fn().mockResolvedValue(undefined);

    await connectWithRetry(connect, { attempts: 5, baseDelayMs: 100, logger, wait });

    expect(connect).toHaveBeenCalledTimes(3);
    expect(wait.mock.calls).toEqual([[100], [200]]);
  });

  it('rethrows the last error once every attempt has failed', async () => {
    const connect = vi
      .fn()
      .mockRejectedValueOnce(new Error('first'))
      .mockRejectedValueOnce(new Error('last'));
    const wait = vi.fn().mockResolvedValue(undefined);

    await expect(
      connectWithRetry(connect, { attempts: 2, baseDelayMs: 100, logger, wait }),
    ).rejects.toThrow('last');
    expect(connect).toHaveBeenCalledTimes(2);
  });
});
