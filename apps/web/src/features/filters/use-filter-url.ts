// The filter bar and the address (SPEC-021 §3.3, E15, E18, PLAN-021 S14): a link's filter is read
// once when the page mounts, every change is written back with a history replace, and relative
// dates are read again every minute and when the window gets focus.
import { urlFilterFor, type Chip, type Filter } from '@surface/domain';
import { toast } from '@surface/ui';
import { useLocation, useRouter } from '@tanstack/react-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { readFilterQuery, writeFilterQuery } from './filter-url.js';

export const UNREADABLE_LINK_MESSAGE =
  "This link's filters couldn't be read, so they were left out.";
export const TOO_LONG_MESSAGE =
  'This filter is too long to share as a link. Save it as a view instead.';

/** The filter the page's address held when it mounted; `undefined` without a readable one. */
export function useLinkFilter(): Filter | undefined {
  const router = useRouter();
  const [link] = useState(() => readFilterQuery(router.history.location.search));
  const told = useRef(false);
  useEffect(() => {
    if (link.kind !== 'invalid' || told.current) return;
    told.current = true;
    toast({ message: UNREADABLE_LINK_MESSAGE });
  }, [link]);
  return link.kind === 'ok' ? link.filter : undefined;
}

/**
 * Keeps `?filter` equal to the bar. Returns whether the filter is too long to be in the address.
 * It also runs when the address changes under the page (a link to the same page without a query),
 * so a copied address never differs from what is shown.
 */
export function useFilterUrl(chips: readonly Chip[], saved: Filter | undefined): boolean {
  const router = useRouter();
  const address = useLocation({ select: (location) => location.href });
  const filter = useMemo(() => urlFilterFor(chips, saved), [chips, saved]);
  // The page stays mounted for a moment while a navigation away is under way: without this it
  // would write its filter onto the next page's address. Team keys are case-insensitive.
  const [own] = useState(() => router.history.location.pathname.toLowerCase());
  useEffect(() => {
    const { pathname, search, hash, state } = router.history.location;
    if (pathname.toLowerCase() !== own) return;
    const next = writeFilterQuery(search, filter).search;
    if (next === search) return;
    router.history.replace(`${pathname}${next}${hash}`, state);
  }, [router, own, address, filter]);
  return useMemo(() => writeFilterQuery('', filter).tooLong, [filter]);
}

/** E18: rows join or leave as time passes, with no delta. Runs only while something filters. */
export function useRelativeClock(active: boolean, refresh: () => void): void {
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(refresh, 60_000);
    window.addEventListener('focus', refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [active, refresh]);
}
