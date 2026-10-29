import type { DgiiEnvironment } from '@billingsoft/shared';
import type { Logger } from '../../lib/logger';
import type { DgiiClient, DirectoryListing } from '../dgii/dgiiClient';
import { currentEnvironment } from '../organizations/environment';
import { DirectoryEntry, type DirectoryEntryAttributes } from './directoryEntry.model';

/**
 * DGII's directory of electronic issuers (implementation plan 3.3), served from BillingSoft's cache
 * rather than asked live on every check: a scheduled job refreshes the whole listing, and a lookup
 * asks DGII only about an issuer the cache does not hold, or holds from too long ago.
 */

export const DIRECTORY_REFRESH_INTERVAL_MS = 12 * 60 * 60_000;
/** An entry older than this outlived a failed refresh; it is checked with DGII before use. */
export const DIRECTORY_MAX_AGE_MS = 2 * DIRECTORY_REFRESH_INTERVAL_MS;

const RNC = /^(\d{9}|\d{11})$/;

export interface DirectoryDependencies {
  clients: (environment: DgiiEnvironment) => Pick<DgiiClient, 'directory' | 'directoryEntry'>;
  logger: Logger;
  now: () => Date;
}

export function createDirectory({ clients, logger, now }: DirectoryDependencies) {
  const entryOf = (
    environment: DgiiEnvironment,
    listing: DirectoryListing,
    refreshedAt: Date,
  ): DirectoryEntryAttributes => ({
    environment,
    ...listing,
    refreshedAt,
  });

  /**
   * Replaces the cache with DGII's current listing, asked with the current tenant's session, and
   * returns how many entries it holds. An empty listing leaves the cache as it is: DGII never lists
   * no issuers at all, so it means something went wrong.
   */
  async function refresh(environment: DgiiEnvironment): Promise<number> {
    const refreshedAt = now();
    const listings = await clients(environment).directory();
    const valid = listings.filter((listing) => RNC.test(listing.rnc));
    if (valid.length < listings.length) {
      logger.warn(
        { skipped: listings.length - valid.length },
        'DGII listed directory entries without a valid RNC',
      );
    }
    if (valid.length === 0) {
      logger.warn({ environment }, 'DGII returned an empty directory; the cache is kept');
      return 0;
    }

    await DirectoryEntry.bulkWrite(
      valid.map((listing) => ({
        replaceOne: {
          filter: { environment, rnc: listing.rnc },
          replacement: entryOf(environment, listing, refreshedAt),
          upsert: true,
        },
      })),
    );
    // Issuers DGII no longer lists.
    await DirectoryEntry.deleteMany({ environment, refreshedAt: { $lt: refreshedAt } });
    logger.info({ environment, entries: valid.length }, 'DGII directory refreshed');
    return valid.length;
  }

  /**
   * The directory entry of the issuer `rnc`, or undefined when it is not an electronic issuer. From
   * the cache when it is recent enough; otherwise from DGII, with the current tenant's session, and
   * cached.
   */
  async function lookup(rnc: string): Promise<DirectoryEntryAttributes | undefined> {
    const environment = await currentEnvironment();
    const cached = await DirectoryEntry.findOne({ environment, rnc }).lean();
    if (cached && now().getTime() - cached.refreshedAt.getTime() < DIRECTORY_MAX_AGE_MS) {
      return cached;
    }

    const listing = await clients(environment).directoryEntry(rnc);
    if (!listing) {
      if (cached) await DirectoryEntry.deleteOne({ environment, rnc });
      return undefined;
    }
    const entry = entryOf(environment, listing, now());
    await DirectoryEntry.replaceOne({ environment, rnc }, entry, { upsert: true });
    return entry;
  }

  return { refresh, lookup };
}

export type Directory = ReturnType<typeof createDirectory>;
