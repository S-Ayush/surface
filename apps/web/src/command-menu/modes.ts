// Prefix modes (SPEC-023 §3.1 item 8): `i `, `u `, `t ` or `l ` limits the menu to one kind.
import type { SearchKind } from '../search/types.js';

export const MODES = {
  issues: { prefix: 'i', chip: 'Issues', kind: 'issue', hint: 'Type to search issues' },
  people: { prefix: 'u', chip: 'People', kind: 'user', hint: 'Type to search people' },
  teams: { prefix: 't', chip: 'Teams', kind: 'team', hint: 'Type to search teams' },
  labels: { prefix: 'l', chip: 'Labels', kind: 'label', hint: 'Type to search labels' },
} as const satisfies Record<
  string,
  { prefix: string; chip: string; kind: SearchKind; hint: string }
>;

export type Mode = keyof typeof MODES;

const PREFIX = /^([iutl]) /i;

/** The mode a typed query starts, and what is left of the query. */
export function readPrefix(query: string): { mode: Mode; rest: string } | undefined {
  const letter = PREFIX.exec(query)?.[1]?.toLowerCase();
  if (letter === undefined) return undefined;
  const mode = (Object.keys(MODES) as Mode[]).find((m) => MODES[m].prefix === letter);
  return mode === undefined ? undefined : { mode, rest: query.slice(2) };
}
