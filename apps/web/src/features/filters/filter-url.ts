// `?filter` in the address (SPEC-021 §3.3, PLAN-021 S14). Pure text in, text out: the router keeps
// the query as typed (PLAN-023 S26), so nothing here goes through a search object, and every other
// parameter is left exactly as it was written.
import { decodeFilterParam, encodeFilterParam, type Filter } from '@surface/domain';

/** §3.3 item 2: the longest encoded value that is written to the address. */
export const FILTER_PARAM_MAX_LENGTH = 4_000;

export type LinkFilter =
  | { readonly kind: 'none' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'ok'; readonly filter: Filter };

const parts = (search: string): string[] =>
  search
    .replace(/^\?/, '')
    .split('&')
    .filter((part) => part !== '');

const isFilterPart = (part: string): boolean => part === 'filter' || part.startsWith('filter=');

/** What a query string's `filter` holds. The first one counts. */
export function readFilterQuery(search: string): LinkFilter {
  const part = parts(search).find(isFilterPart);
  if (part === undefined) return { kind: 'none' };
  // base64url needs no percent-decoding, so an escaped value is not one we wrote.
  const decoded = decodeFilterParam(part.slice('filter='.length));
  return decoded.ok ? { kind: 'ok', filter: decoded.filter } : { kind: 'invalid' };
}

/**
 * The query string with `filter` set to this filter, or without it for `undefined` and for a
 * filter too long to share (E15: a copied address never carries another filter than the one shown).
 */
export function writeFilterQuery(
  search: string,
  filter: Filter | undefined,
): { readonly search: string; readonly tooLong: boolean } {
  const rest = parts(search).filter((part) => !isFilterPart(part));
  const value = filter === undefined ? undefined : encodeFilterParam(filter);
  const tooLong = value !== undefined && value.length > FILTER_PARAM_MAX_LENGTH;
  if (value !== undefined && !tooLong) rest.push(`filter=${value}`);
  return { search: rest.length === 0 ? '' : `?${rest.join('&')}`, tooLong };
}
