import { pino, type Logger } from 'pino';
import type { Env } from '../config/env';

export type { Logger };

/**
 * Structured JSON logs (Render collects stdout). Credentials never reach the logs: auth headers and
 * cookies are redacted from every request log line.
 */
export function createLogger(level: Env['LOG_LEVEL']): Logger {
  return pino({
    level,
    redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
  });
}
