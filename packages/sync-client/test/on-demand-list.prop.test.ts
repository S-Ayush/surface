/**
 * PLAN-021 S11a, SPEC-021 §5.4 item 5, AC-45: the rule of the saved on-demand list as a property.
 *
 * **Whenever a partial load finishes, every non-member team it stored is in the saved list.** "Stored"
 * is what the replica reports: a team whose cursor (`teamThrough`) is saved, the set
 * `readBytes().teamBytes` names. The model's calls take a team out of the list only in the call that deletes its rows.
 *
 * Two tabs share one replica (memory: one object; IndexedDB: two connections). A random sequence
 * of steps, each one storage call or one tab's start, runs against it, and after every step the
 * property checks the rule **and** that the list, the cursors, the sizes' teams and the stored rows
 * equal a model written here, separately from the code under test (a plain map of teams to what
 * they hold). Any prefix of a sequence is a crash between two calls: a `touch` with no `load`
 * after it, a `load` with no `touch` before it, a removal that never ran. The steps:
 * touches; partial writes (loads) of teams that are or aren't members; early rows that have no
 * cursor; the user's own issues kept through `user:`; removals and startups (the cut at five, a
 * team another tab holds is skipped); full bootstraps and the writes of a tab that missed them,
 * which are refused; teams that become and stop being members.
 *
 * The rule is stated for the storage calls. A team that stops being a member while stored and
 * unlisted breaks it until the tab removes it or the next start does (that is membership changing,
 * not a storage call), so the check skips such a team while it is in `exempt`, and the end of every
 * case runs the startups that clear it.
 *
 * **What it does not cover:** its `startup` step reads storage and restates the manager's rule, so
 * it cannot catch a mistake in how `subscriptions.ts` finds the teams (for example collecting the
 * pool's unkept rows after `#prune()` has dropped them). `startup-cleanup.test.ts` covers the real
 * manager.
 *
 * By hand, the property fails if: `touchOnDemand` cut the list (the model's list is longer than
 * the stored one at the first sixth team); a list from an earlier read were saved (two tabs'
 * touches or a removal and a touch lose an entry: the list differs from the model); an entry were
 * removed without its rows (a stored team is unlisted: the rule); rows were saved without their
 * entry (`load` with no `onDemand`, then the rule fails at once for a non-member team); or the
 * startup depended on sizes (an early row has no size entry, so its team would stay and the
 * rows differ from the model).
 */
import { afterAll, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { IssueShape, SyncStorage } from '../src/storage/types.js';
import { propertyParameters } from './support/fc.js';
import { id } from './support/models.js';
import { BACKENDS, closePorts, uniqueName } from './support/storage.js';

const MODELS = ['Task', 'TaskPart', 'TaskNote'];
const SHAPE: IssueShape = {
  issue: 'Task',
  children: [{ model: 'TaskPart', field: 'issueId' }],
  content: [{ model: 'TaskNote', field: 'issueId' }],
};
const CONTENT = [{ model: 'TaskNote', field: 'issueId', parent: 'Task' }];
const HASH = 'a'.repeat(64);
const ME = 'user:me';
const LIMIT = 2;
const TEAMS = [3, 4, 5, 6].map(id);

type Kind = 'a' | 'e' | 'u';
type Tab = 0 | 1;
type Step =
  | { kind: 'touch' | 'load' | 'early' | 'userRow' | 'remove'; tab: Tab; team: string }
  | { kind: 'startup' | 'bootstrap'; tab: Tab }
  | { kind: 'refused'; tab: Tab; team: string; removal: boolean }
  | { kind: 'hold' | 'release' | 'member' | 'unmember'; team: string };

const tab = fc.constantFrom<Tab>(0, 1);
const team = fc.constantFrom(...TEAMS);
const step: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 5,
    arbitrary: fc.record({ kind: fc.constant('touch' as const), tab, team }),
  },
  { weight: 5, arbitrary: fc.record({ kind: fc.constant('load' as const), tab, team }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('early' as const), tab, team }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('userRow' as const), tab, team }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('remove' as const), tab, team }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('startup' as const), tab }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('bootstrap' as const), tab }) },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant('refused' as const),
      tab,
      team,
      removal: fc.boolean(),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constantFrom(
        'hold' as const,
        'release' as const,
        'member' as const,
        'unmember' as const,
      ),
      team,
    }),
  },
);

/** What the replica must hold, written without the storage code. */
interface Model {
  list: string[];
  cursors: Set<string>;
  rows: Map<string, Set<Kind>>;
  members: Set<string>;
  /** Teams another tab holds: a removal finds the lock taken and skips them. */
  held: Set<string>;
  /** Stored, unlisted teams that stopped being members: see the header. */
  exempt: Set<string>;
}

const rowId = (teamId: string, kind: Kind) => `${teamId}-${kind}`;
const taskRow = (teamId: string, kind: Kind, extraGroups: string[] = []) => ({
  id: rowId(teamId, kind),
  teamId,
  title: `${kind} of ${teamId}`,
  groups: kind === 'u' ? [ME] : [`team:${teamId}`, ...extraGroups],
});
const kindsOf = (model: Model, teamId: string) => model.rows.get(teamId) ?? new Set<Kind>();

/** The removal's effect on the model: the team's own rows, cursor and entry go; `u` stays. */
function removed(model: Model, teamId: string): void {
  const kinds = kindsOf(model, teamId);
  model.rows.set(teamId, new Set(kinds.has('u') ? ['u'] : []));
  model.cursors.delete(teamId);
  model.list = model.list.filter((t) => t !== teamId);
  model.exempt.delete(teamId);
}

afterAll(closePorts);

describe.each(BACKENDS.filter((backend) => backend.name !== 'indexeddb via worker rpc'))(
  '$name storage, the saved on-demand list',
  (backend) => {
    it('has every stored non-member team in the list after every call, and matches the model', async () => {
      await fc.assert(
        fc.asyncProperty(fc.array(step, { maxLength: 36 }), async (steps) => {
          const name = uniqueName();
          const tabs = [
            await backend.open(name, MODELS, CONTENT, SHAPE),
            await backend.open(name, MODELS, CONTENT, SHAPE),
          ] as const;
          let version = 10;
          let current = await tabs[0].beginBootstrap({
            schemaHash: HASH,
            lastSyncId: version,
            groups: ['workspace'],
          });
          await tabs[0].finishBootstrap(current);
          const generations = [current, current];
          const model: Model = {
            list: [],
            cursors: new Set(),
            rows: new Map(),
            members: new Set(),
            held: new Set(),
            exempt: new Set(),
          };
          const keepOf = () => ['workspace', ME, ...[...model.members].map((t) => `team:${t}`)];
          /** The generation tab `at` writes with, and whether storage accepts it now. */
          const writing = (at: Tab) => ({
            generation: generations[at] ?? current,
            ok: generations[at] === current,
          });

          const check = async (label: string) => {
            const storage = tabs[0];
            const list = await storage.readOnDemand();
            const meta = await storage.readMeta();
            const cursors = Object.keys(meta?.teamThrough ?? {}).sort();
            const reported = Object.keys((await storage.readBytes())?.teamBytes ?? {}).sort();
            const rows = (await storage.readRows('Task', undefined, 1000)).rows
              .map((r) => r.row.id)
              .sort();
            const expectedRows = [...model.rows].flatMap(([t, kinds]) =>
              [...kinds].map((kind) => rowId(t, kind)),
            );
            expect(list, `the list after ${label}`).toEqual(model.list);
            expect(cursors, `the cursors after ${label}`).toEqual([...model.cursors].sort());
            expect(reported, `the stored teams after ${label}`).toEqual(cursors);
            expect(rows, `the rows after ${label}`).toEqual(expectedRows.sort());
            // The rule.
            for (const stored of cursors) {
              if (model.members.has(stored) || model.exempt.has(stored)) continue;
              expect(list, `${stored} is stored and unlisted after ${label}`).toContain(stored);
            }
          };

          /** One tab's start: refresh its generation, cut to the first `LIMIT`, remove what it can. */
          const startup = async (at: Tab) => {
            const storage = tabs[at];
            const meta = await storage.readMeta();
            if (meta === undefined) throw new Error('The replica should exist.');
            generations[at] = meta.generation;
            const list = await storage.readOnDemand();
            const kept = new Set(list.slice(0, LIMIT));
            const keepGroups = new Set([...keepOf(), ...[...kept].map((t) => `team:${t}`)]);
            const stored = (await storage.readRows('Task', undefined, 1000)).rows.map((r) => r.row);
            const fromRows = stored
              .filter((row) => {
                const groups: unknown = row['groups'];
                return !(Array.isArray(groups) && groups.some((g) => keepGroups.has(String(g))));
              })
              .map((row) => String(row['teamId']));
            // The teams come from the list, the cursors and the rows: never from the sizes.
            const doomed = [
              ...new Set([
                ...list.slice(LIMIT),
                ...Object.keys(meta.teamThrough ?? {}),
                ...fromRows,
              ]),
            ]
              .filter((t) => !kept.has(t) && !model.members.has(t))
              .sort();
            const modelKept = new Set(model.list.slice(0, LIMIT));
            const expected = [
              ...new Set([
                ...model.list.slice(LIMIT),
                ...model.cursors,
                ...[...model.rows]
                  .filter(([, kinds]) => kinds.has('a') || kinds.has('e'))
                  .map(([t]) => t),
              ]),
            ]
              .filter((t) => !modelKept.has(t) && !model.members.has(t))
              .sort();
            expect(doomed, 'what the start removes').toEqual(expected);
            for (const doomedTeam of doomed) {
              if (model.held.has(doomedTeam)) continue;
              await storage.removeTeamRows(meta.generation, {
                shape: SHAPE,
                teams: [doomedTeam],
                keep: [...keepGroups],
                onDemand: true,
              });
              removed(model, doomedTeam);
              await check(`the start removed ${doomedTeam}`);
            }
          };

          try {
            await check('the first bootstrap');
            for (const s of steps) {
              version += 1;
              const label = JSON.stringify(s);
              switch (s.kind) {
                case 'touch': {
                  await tabs[s.tab].touchOnDemand([s.team]);
                  model.list = [s.team, ...model.list.filter((t) => t !== s.team)];
                  model.exempt.delete(s.team);
                  break;
                }
                case 'load': {
                  const { generation, ok } = writing(s.tab);
                  // The answer carries the user's own issue of the team when it is stored.
                  const rows = [{ model: 'Task', row: taskRow(s.team, 'a'), archived: false }];
                  if (kindsOf(model, s.team).has('u')) {
                    const row = { ...taskRow(s.team, 'u'), groups: [`team:${s.team}`, ME] };
                    rows.push({ model: 'Task', row, archived: false });
                  }
                  const write = tabs[s.tab].writePartialRows(generation, {
                    shape: SHAPE,
                    teams: [s.team],
                    rows,
                    version,
                    through: version,
                    onDemand: model.members.has(s.team) ? [] : [s.team],
                  });
                  if (!ok) {
                    await expect(write).rejects.toThrow();
                    break;
                  }
                  await write;
                  model.rows.set(
                    s.team,
                    new Set(kindsOf(model, s.team).has('u') ? ['a', 'u'] : ['a']),
                  );
                  model.cursors.add(s.team);
                  if (!model.members.has(s.team) && !model.list.includes(s.team)) {
                    model.list = [s.team, ...model.list];
                  }
                  if (model.list.includes(s.team)) model.exempt.delete(s.team);
                  break;
                }
                case 'early':
                case 'userRow': {
                  const { generation, ok } = writing(s.tab);
                  const kind: Kind = s.kind === 'early' ? 'e' : 'u';
                  const write = tabs[s.tab].applyChanges(
                    generation,
                    [{ kind: 'upsert', model: 'Task', version, row: taskRow(s.team, kind) }],
                    version,
                  );
                  if (!ok) {
                    await expect(write).rejects.toThrow();
                    break;
                  }
                  await write;
                  model.rows.set(s.team, new Set([...kindsOf(model, s.team), kind]));
                  break;
                }
                case 'remove': {
                  // The manager removes only a team it doesn't keep, under the lock it can get.
                  if (model.members.has(s.team) || model.held.has(s.team)) break;
                  const { generation, ok } = writing(s.tab);
                  const write = tabs[s.tab].removeTeamRows(generation, {
                    shape: SHAPE,
                    teams: [s.team],
                    keep: keepOf(),
                    onDemand: true,
                  });
                  if (!ok) {
                    await expect(write).rejects.toThrow();
                    break;
                  }
                  await write;
                  removed(model, s.team);
                  break;
                }
                case 'refused': {
                  const stale = 'a-generation-that-is-gone';
                  const write = s.removal
                    ? tabs[s.tab].removeTeamRows(stale, {
                        shape: SHAPE,
                        teams: [s.team],
                        keep: keepOf(),
                        onDemand: true,
                      })
                    : tabs[s.tab].writePartialRows(stale, {
                        shape: SHAPE,
                        teams: [s.team],
                        rows: [{ model: 'Task', row: taskRow(s.team, 'a'), archived: false }],
                        version,
                        through: version,
                        onDemand: [s.team],
                      });
                  await expect(write).rejects.toThrow();
                  break;
                }
                case 'startup':
                  await startup(s.tab);
                  break;
                case 'bootstrap': {
                  const next = await tabs[s.tab].beginBootstrap({
                    schemaHash: HASH,
                    lastSyncId: version,
                    groups: [
                      'workspace',
                      ...[...model.members].map((t): `team:${string}` => `team:${t}`),
                    ],
                  });
                  await tabs[s.tab].finishBootstrap(next);
                  current = next;
                  generations[s.tab] = next;
                  model.rows = new Map();
                  model.cursors = new Set(model.members);
                  for (const t of [...model.exempt])
                    if (!model.cursors.has(t)) model.exempt.delete(t);
                  break;
                }
                case 'hold':
                  model.held.add(s.team);
                  break;
                case 'release':
                  model.held.delete(s.team);
                  break;
                case 'member':
                  model.members.add(s.team);
                  model.exempt.delete(s.team);
                  break;
                case 'unmember':
                  if (
                    model.members.delete(s.team) &&
                    model.cursors.has(s.team) &&
                    !model.list.includes(s.team)
                  ) {
                    model.exempt.add(s.team);
                  }
                  break;
              }
              await check(label);
            }

            // The start that follows clears what membership left unlisted, and cuts to `LIMIT`.
            model.held.clear();
            await startup(0);
            await startup(1);
            for (const stored of model.cursors) {
              if (model.members.has(stored)) continue;
              expect(model.list.slice(0, LIMIT), 'a stored team past the cut').toContain(stored);
            }
            expect(model.exempt.size).toBe(0);
          } finally {
            for (const storage of new Set<SyncStorage>(tabs)) await storage.close();
          }
        }),
        // A seed of its own, so this property's cases don't follow those of the other suites.
        propertyParameters({ seed: 20261203, numRuns: backend.name === 'memory' ? 200 : 60 }),
      );
    }, 240_000);
  },
);
