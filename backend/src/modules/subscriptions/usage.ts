import type { Types } from 'mongoose';
import { runAsPlatform, type PlatformScope } from '../../tenancy/tenantContext';
import { EcfDocument } from '../documents/ecfDocument.model';
import { transactionsFilter } from './billing';

/**
 * The transactions of `period` of each of the Organizations `ids`, in one cross-Organization read
 * (platform mode, recorded for `scope`). An Organization that issued none is absent from the map.
 */
export async function transactionsByOrganization(
  ids: Types.ObjectId[],
  period: { start: Date; end: Date },
  scope: PlatformScope,
): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const counts = await runAsPlatform(scope, () =>
    EcfDocument.aggregate<{ _id: Types.ObjectId; used: number }>([
      { $match: { organizationId: { $in: ids }, ...transactionsFilter(period) } },
      { $group: { _id: '$organizationId', used: { $sum: 1 } } },
    ]),
  );
  return new Map(counts.map(({ _id, used }) => [String(_id), used]));
}
