// The command menu's rows with search and recents joined in (SPEC-023 §3.1): entity sections take
// their place among the command sections, and a mode leaves only its own kind.
import type { SearchKind, SearchOptions, SearchResult } from '../search/types.js';
import { entityOf, recentsOf, type Entity, type EntityContext } from './entity.js';
import { SECTIONS, type Command, type Section } from './model.js';
import { MODES, type Mode } from './modes.js';
import type { RankedSection } from './ranking.js';
import { toRows, type Row } from './state.js';

/** SPEC-023 §3.1: at most 8 issues, 5 of everything else. Projects are commands already. */
export const MENU_SEARCH: SearchOptions = {
  limits: { issue: 8, user: 5, team: 5, view: 5, label: 5 },
};
export const MODE_SEARCH: SearchOptions = {
  limits: { issue: 50, user: 50, team: 50, label: 50 },
};

const ENTITY_SECTIONS: readonly (readonly [Section, SearchKind])[] = [
  ['quick', 'issue'],
  ['people', 'user'],
  ['teams', 'team'],
  ['views', 'view'],
  ['labels', 'label'],
];

export interface MenuRowsInput {
  /** The ranked commands (already empty in a mode). */
  readonly commands: readonly RankedSection[];
  /** Every offered command by id, for the recent ones. */
  readonly offered: (id: string) => Command | undefined;
  readonly query: string;
  readonly mode: Mode | null;
  /** Null before the replica is ready. */
  readonly entities: EntityContext | null;
  readonly userId: string | null;
  readonly result: SearchResult;
  readonly building: boolean;
  readonly unavailable?: boolean;
  /** Set when the app can navigate: "Search for …" (§3.1 item 7). */
  readonly search?: Command;
}

const headed = (section: Section, entities: readonly Entity[]): Row[] =>
  entities.length === 0
    ? []
    : [
        { kind: 'header', id: `section:${section}`, section },
        ...entities.map((entity): Row => ({
          kind: 'entity',
          id: `${section}:${entity.id}`,
          section,
          entity,
        })),
      ];

export function menuRows(input: MenuRowsInput): Row[] {
  const { entities, query, mode } = input;
  const typed = query.trim() !== '';
  const bySection = new Map<Section, Row[]>();
  for (const ranked of input.commands) bySection.set(ranked.section, toRows([ranked]));

  if (entities !== null && typed) {
    for (const [section, kind] of ENTITY_SECTIONS) {
      if (mode !== null && MODES[mode].kind !== kind) continue;
      const found = input.result.matches[kind].flatMap(
        (match) => entityOf(entities, kind, match.id, match.ranges) ?? [],
      );
      bySection.set(section, headed(section, found));
    }
    const note =
      input.unavailable === true
        ? { id: 'unavailable', text: 'Search is unavailable. Reload to try again.' }
        : input.building && (mode === null || mode === 'issues')
          ? { id: 'indexing', text: 'Indexing issues…' }
          : undefined;
    if (note !== undefined) {
      bySection.set('quick', [
        { kind: 'header', id: 'section:quick', section: 'quick' },
        { kind: 'note', ...note },
        ...(bySection.get('quick')?.slice(1) ?? []),
      ]);
    }
  } else if (entities !== null && input.userId !== null) {
    const recents = recentsOf(entities, input.userId);
    if (mode === 'issues' || mode === 'people') {
      const kind = MODES[mode].kind;
      bySection.set(
        'recent',
        headed(
          'recent',
          recents.items.filter((item) => item.kind === kind),
        ),
      );
    } else if (mode === null) {
      const commands = recents.commandIds.flatMap((id): Row[] => {
        const command = input.offered(id);
        return command === undefined
          ? []
          : [
              {
                kind: 'command',
                id: `recent:${command.id}`,
                entry: { command, section: 'recent', score: 0, indices: [] },
              },
            ];
      });
      const items = headed('recent', recents.items).slice(1);
      const rows = [...items, ...commands];
      if (rows.length > 0) {
        bySection.set('recent', [
          { kind: 'header', id: 'section:recent', section: 'recent' },
          ...rows,
        ]);
      }
    }
  }
  if (input.search !== undefined && query.trim().length >= 2 && mode === null) {
    bySection.set('search', [
      {
        kind: 'command',
        id: input.search.id,
        entry: { command: input.search, section: 'search', score: 0, indices: [] },
      },
    ]);
  }
  return SECTIONS.flatMap((section) => bySection.get(section) ?? []);
}
