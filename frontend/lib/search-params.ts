/** A page's search params, as Next.js passes them to a page. */
export type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** The single value of `name`, or an empty string when absent or repeated. */
export async function singleSearchParam(searchParams: SearchParams, name: string): Promise<string> {
  const value = (await searchParams)[name];
  return typeof value === 'string' ? value : '';
}
