import type { Types } from 'mongoose';
import { runAsPlatform, type PlatformScope } from '../../tenancy/tenantContext';
import { EcfDocument } from '../documents/ecfDocument.model';
import { transactionsFilter, trialDocumentsFilter } from './billing';

/**
 * The transactions each Organization issued in its own window, in one cross-Organization read
 * (platform mode, recorded for `scope`): every plan counts them from the day its cycle starts, so
 * Organizations do not share a window. An Organization that issued none is absent from the map.
 */
export async function transactionsInWindows(
  windows: { id: Types.ObjectId; start: Date; end: Date }[],
  scope: PlatformScope,
): Promise<Map<string, number>> {
  if (windows.length === 0) return new Map();
  const counts = await runAsPlatform(scope, () =>
    EcfDocument.aggregate<{ _id: Types.ObjectId; used: number }>([
      {
        $match: {
          $or: windows.map(({ id, start, end }) => ({
            organizationId: id,
            ...transactionsFilter({ start, end }),
          })),
        },
      },
      { $group: { _id: '$organizationId', used: { $sum: 1 } } },
    ]),
  );
  return new Map(counts.map(({ _id, used }) => [String(_id), used]));
}

/** The transactions of `period` of each of the Organizations `ids`: one window for all of them. */
export const transactionsByOrganization = (
  ids: Types.ObjectId[],
  period: { start: Date; end: Date },
  scope: PlatformScope,
): Promise<Map<string, number>> =>
  transactionsInWindows(
    ids.map((id) => ({ id, ...period })),
    scope,
  );

/**
 * The production documents `id` issued on its free trial, whenever (platform mode, recorded for
 * `scope`): the trial's limits count them, and no plan's transactions do.
 */
export const trialDocumentsOf = (id: Types.ObjectId, scope: PlatformScope): Promise<number> =>
  runAsPlatform(scope, () =>
    EcfDocument.countDocuments({ organizationId: id, ...trialDocumentsFilter() }),
  );
