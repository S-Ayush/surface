// The Search page's address (SPEC-023 §3.2 item 3): `/search?q=…&includeArchived=…`. Pure.
export const SEARCH_PATH = '/search';

export function searchPath(query: string): string {
  const text = query.trim();
  return text === '' ? SEARCH_PATH : `${SEARCH_PATH}?q=${encodeURIComponent(text)}`;
}

export function readSearchQuery(search: string): {
  readonly q: string;
  readonly includeArchived: boolean | undefined;
} {
  const params = new URLSearchParams(search);
  const archived = params.get('includeArchived');
  return {
    q: params.get('q') ?? '',
    includeArchived: archived === 'true' ? true : archived === 'false' ? false : undefined,
  };
}

/** The query string that shows this state; other parameters (`filter`) are kept. */
export function writeSearchQuery(
  search: string,
  state: { readonly q: string; readonly includeArchived: boolean | undefined },
): string {
  const params = new URLSearchParams(search);
  if (state.q === '') params.delete('q');
  else params.set('q', state.q);
  if (state.includeArchived === undefined) params.delete('includeArchived');
  else params.set('includeArchived', String(state.includeArchived));
  const text = params.toString();
  return text === '' ? '' : `?${text}`;
}
