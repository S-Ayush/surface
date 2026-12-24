// SPEC-032 §6, AC-11: `current`, `next` and `previous` in a `cycle` filter are read from the cycles
// the actor sees, before the filter is compiled. The statement is rendered (no database) and
// answered with scripted rows.
//
// Mutations to check (not run): drop `arrayOverlaps(cycles.syncGroups, …)` (a private team's cycle
// would be named by a word); drop the key-team condition (a key limited to ENG would match OPS's
// current cycle); skip the `hasCycleWords` early return (every list would read the cycles table).
import { randomUUID } from 'node:crypto';
import type { Filter } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import { expandCycleWordsFor } from '../src/executor/cycle-words.js';
import { actorFor } from './helpers.js';
import { recordingDb } from './support/scripted-db.js';

const ENG = randomUUID();
const me = randomUUID();
const active = randomUUID();
const upcoming = randomUUID();
const done = randomUUID();

const at = (day: number) => `2026-12-${String(day).padStart(2, '0')}T00:00:00.000Z`;
const rows = [
  [done, ENG, 1, 'completed', at(1), at(8)],
  [active, ENG, 2, 'active', at(8), at(15)],
  [upcoming, ENG, 3, 'upcoming', at(15), at(22)],
];

const word = (value: string[]): Filter => ({ field: 'cycle', op: 'in', value });

describe('expandCycleWordsFor', () => {
  it('replaces the words with the ids of the cycles the actor sees', async () => {
    const { db, statements } = recordingDb(() => rows);
    const out = await expandCycleWordsFor(db, actorFor({ id: me }), word(['current', 'next']));
    expect(out).toEqual(word([active, upcoming]));
    const text = statements[0]?.text ?? '';
    expect(text).toContain('from "cycles"');
    expect(text).toContain('"sync_groups" &&');
  });

  it('limits a key to its teams', async () => {
    const { db, statements } = recordingDb(() => []);
    const key = actorFor(
      { id: me },
      {
        kind: 'api',
        apiKey: { id: 'k', permissions: null, teamIds: [ENG], allowDestructive: true },
      },
    );
    await expandCycleWordsFor(db, key, word(['previous']));
    expect(statements[0]?.text).toMatch(/"team_id" in \(\$\d+\)|"team_id" = ANY/i);
  });

  it('reads nothing when the filter holds no word', async () => {
    const { db, statements } = recordingDb(() => rows);
    const filter = word([active]);
    expect(await expandCycleWordsFor(db, actorFor({ id: me }), filter)).toBe(filter);
    expect(statements).toEqual([]);
  });

  it('names no row when the actor sees no cycle, so the word matches nothing', async () => {
    const { db } = recordingDb(() => []);
    const out = await expandCycleWordsFor(db, actorFor({ id: me }), word(['current']));
    expect(out).toEqual(word(['00000000-0000-4000-8000-000000000000']));
  });
});
