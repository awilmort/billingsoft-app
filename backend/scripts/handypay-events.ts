// Shows the SHAPE of the webhooks HandyPay delivered (docs/HANDYPAY_INTEGRATION_PLAN.md, Phase 0):
// each stored event's type and status, and the paths and types of its payload, never its values, so
// nothing personal or secret is printed. HandyPay does not document these payloads; this is how
// `modules/collections/events.ts` is checked against what it really sends.
//
//   npm run handypay:events            (the latest 15)
//   npm run handypay:events -- --type invoice.paid
import { parseArgs } from 'node:util';
import { loadEnv } from '../src/config/env';
import { connectMongo, disconnectMongo } from '../src/db/mongo';
import { createLogger } from '../src/lib/logger';
import { ProviderEventModel } from '../src/modules/collections/providerEvent.model';

const { values } = parseArgs({
  options: { type: { type: 'string' }, limit: { type: 'string', default: '15' } },
});

/** `{ a: { b: 1, c: ['x'] } }` → `a.b: number`, `a.c[]: string`. */
function shapeOf(value: unknown, path = ''): string[] {
  if (Array.isArray(value)) {
    return value.length === 0 ? [`${path}[]: empty`] : shapeOf(value[0], `${path}[]`);
  }
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, inner]) =>
      shapeOf(inner, path ? `${path}.${key}` : key),
    );
  }
  return [`${path}: ${value === null ? 'null' : typeof value}`];
}

const env = loadEnv();
await connectMongo(env.MONGODB_URI, createLogger('warn'));
try {
  const events = await ProviderEventModel.find(values.type ? { type: values.type } : {})
    .sort({ receivedAt: -1 })
    .limit(Number(values.limit));
  if (events.length === 0) console.log('No events stored yet. Complete a sandbox checkout first.');
  for (const event of events) {
    console.log(
      `\n${event.type}  [${event.status}]  ${event.receivedAt.toISOString()}${event.problem ? `\n  problem: ${event.problem}` : ''}`,
    );
    for (const line of shapeOf(event.payload)) console.log(`  ${line}`);
  }
} finally {
  await disconnectMongo();
}
