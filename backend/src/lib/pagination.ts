import { z } from 'zod';

/** A list's `?page=`, from 1; anything that is not a page number reads as the first page. */
export const pageSchema = z.coerce.number().int().min(1).catch(1);

/** The `skip`/`limit` of `page` (from 1) in pages of `pageSize`. */
export const pageWindow = (page: number, pageSize: number) => ({
  skip: (page - 1) * pageSize,
  limit: pageSize,
});
