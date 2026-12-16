/** Where a member's profile lives (SPEC-023 §3.7 item 3). The segment is the unique handle. */
export type ProfileTab = 'assigned' | 'created';

export function profilePath(displayName: string, tab: ProfileTab = 'assigned'): string {
  const base = `/profiles/${encodeURIComponent(displayName)}`;
  return tab === 'assigned' ? base : `${base}/created`;
}
