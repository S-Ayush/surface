// The last 5 searches run on this device, per user (SPEC-023 §3.5, E29, E39). Cleared at sign-out.
type Kv = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export const RECENT_SEARCH_LIMIT = 5;
const key = (userId: string) => `surface.recentSearches.${userId}`;

function storageOrNull(): Kv | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readRecentSearches(userId: string, storage: Kv | null = storageOrNull()): string[] {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(key(userId)) ?? '[]');
    return Array.isArray(parsed)
      ? parsed.filter((q): q is string => typeof q === 'string').slice(0, RECENT_SEARCH_LIMIT)
      : [];
  } catch {
    return [];
  }
}

export function addRecentSearch(
  userId: string,
  query: string,
  storage: Kv | null = storageOrNull(),
): void {
  const text = query.trim();
  if (text === '') return;
  const next = [text, ...readRecentSearches(userId, storage).filter((q) => q !== text)];
  try {
    storage?.setItem(key(userId), JSON.stringify(next.slice(0, RECENT_SEARCH_LIMIT)));
  } catch {
    // A full or blocked store only means no history.
  }
}

export function clearRecentSearches(userId: string, storage: Kv | null = storageOrNull()): void {
  try {
    storage?.removeItem(key(userId));
  } catch {
    // Nothing to clear if it can't be reached.
  }
}
