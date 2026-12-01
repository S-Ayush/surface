// PLAN-021 S10, SPEC-021 AC-18: whatever mix of bootstrap, delta, partial write and removal a
// replica sees, its reported sizes equal an independent recount of the rows it stores, on every
// backend. The oracle measures stored rows with a `TextEncoder` and its own team rule, not with
// the code under test.
//
// The rule it checks (the user's decision of 2026-11-30, SPEC-021 §5.4 item 3): the stored total
// counts every stored row, and a team is reported, with the bytes of its stored rows, only while it
// is loaded (a bootstrap's team group or a partial load, until its removal). Removals sometimes
// keep the user's own issues, whose stored groups still name the removed team: the total counts
// them and the removed team is not reported. The test tracks which teams are loaded itself, and
// also whether the bootstrap is finished: while one is unfinished (cursors saved, rows not all
// there) no team is reported, so dropping the `ready` check of `bytesOf` fails this test. It also
// stops a load (a refused write saves nothing), closes and reopens the storage, and clears it.
import fc from 'fast-check';
import { afterAll, describe, expect, it } from 'vitest';
import type { IssueShape, StoredChange, SyncStorage } from '../src/storage/types.js';
import { propertyParameters } from './support/fc.js';
import { BACKENDS, closePorts, uniqueName } from './support/storage.js';

const MODELS = ['Task', 'TaskPart', 'Other'];
const SHAPE: IssueShape = {
  issue: 'Task',
  children: [{ model: 'TaskPart', field: 'issueId' }],
  content: [],
};
const HASH = 'a'.repeat(64);
const TEAMS = ['t1', 't2'] as const;

type Model = 'Task' | 'TaskPart' | 'Other';
type Held = 'team' | 'user' | 'both' | 'none';
interface Spec {
  readonly model: Model;
  readonly n: number;
  readonly team: 0 | 1;
  readonly held: Held;
  readonly title: string;
}

const spec: fc.Arbitrary<Spec> = fc.record({
  model: fc.constantFrom<Model>('Task', 'TaskPart', 'Other'),
  n: fc.integer({ min: 1, max: 5 }),
  team: fc.constantFrom<0 | 1>(0, 1),
  held: fc.constantFrom<Held>('team', 'user', 'both', 'none'),
  title: fc.constantFrom('', 'plain', 'é', '🚀', '\uD800', 'x'.repeat(40)),
});

/** A row for `spec`: an Other row has no team; the others carry `teamId` and one kind of group. */
function rowOf(s: Spec, team = TEAMS[s.team]): Record<string, unknown> & { id: string } {
  const id = `${s.model}-${s.n}`;
  if (s.model === 'Other') return { id, title: s.title };
  const base = { id, teamId: team, issueId: `Task-${s.n}`, title: s.title };
  if (s.held === 'team') return { ...base, groups: [`team:${team}`] };
  if (s.held === 'user') return { ...base, groups: ['user:me'] };
  if (s.held === 'both') return { ...base, groups: [`team:${team}`, 'user:me'] };
  return base;
}

type Op =
  | { kind: 'bootstrap'; rows: Spec[]; teams: (0 | 1)[] }
  | { kind: 'delta'; upserts: Spec[]; deletes: Spec[] }
  | { kind: 'partial'; team: 0 | 1; rows: Spec[] }
  | { kind: 'remove'; team: 0 | 1; keepMine: boolean }
  // A bootstrap that is left unfinished (a failed or abandoned load), and the finish of one.
  | { kind: 'unfinished'; rows: Spec[]; teams: (0 | 1)[] }
  | { kind: 'finish' }
  // A partial load that is stopped: the write is refused and saves nothing.
  | { kind: 'stopped'; team: 0 | 1; rows: Spec[] }
  | { kind: 'reopen' }
  | { kind: 'clear' };

const op: fc.Arbitrary<Op> = fc.oneof(
  fc.record({
    kind: fc.constant('bootstrap' as const),
    rows: fc.array(spec, { maxLength: 8 }),
    teams: fc.subarray<0 | 1>([0, 1]),
  }),
  fc.record({
    kind: fc.constant('delta' as const),
    upserts: fc.array(spec, { maxLength: 4 }),
    deletes: fc.array(spec, { maxLength: 2 }),
  }),
  fc.record({
    kind: fc.constant('partial' as const),
    team: fc.constantFrom<0 | 1>(0, 1),
    rows: fc.array(spec, { maxLength: 6 }),
  }),
  fc.record({
    kind: fc.constant('remove' as const),
    team: fc.constantFrom<0 | 1>(0, 1),
    keepMine: fc.boolean(),
  }),
  fc.record({
    kind: fc.constant('unfinished' as const),
    rows: fc.array(spec, { maxLength: 6 }),
    // At least one team, so the cursor is saved before the rows are all there.
    teams: fc.subarray<0 | 1>([0, 1], { minLength: 1 }),
  }),
  fc.constant({ kind: 'finish' as const }),
  fc.record({
    kind: fc.constant('stopped' as const),
    team: fc.constantFrom<0 | 1>(0, 1),
    rows: fc.array(spec, { maxLength: 4 }),
  }),
  fc.constant({ kind: 'reopen' as const }),
  fc.constant({ kind: 'clear' as const }),
);

/**
 * The sizes a recount of the stored rows gives, by the spec's rules, measured independently:
 * every stored row in the total, and for each loaded team the bytes of its rows that name it.
 */
async function oracle(storage: SyncStorage, loaded: ReadonlySet<string>, ready: boolean) {
  let storedBytes = 0;
  const teamBytes: Record<string, number> = {};
  // While a bootstrap is unfinished its teams' cursors are saved before their rows: none is shown.
  const shown = ready ? loaded : new Set<string>();
  for (const team of shown) teamBytes[team] = 0;
  for (const model of MODELS) {
    const page = await storage.readRows(model, undefined, 10_000);
    for (const { row } of page.rows) {
      const bytes = new TextEncoder().encode(JSON.stringify(row)).length;
      storedBytes += bytes;
      const team = row['teamId'];
      const groups = row['groups'];
      const counted =
        model !== 'Other' &&
        typeof team === 'string' &&
        (!Array.isArray(groups) || groups.includes(`team:${team}`));
      if (counted && shown.has(team)) teamBytes[team] = (teamBytes[team] ?? 0) + bytes;
    }
  }
  return { storedBytes, teamBytes };
}

afterAll(closePorts);

describe.each(BACKENDS)('$name storage, replica sizes as a property', (backend) => {
  it('equal a recount of the stored rows after every write', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(op, { minLength: 1, maxLength: 12 }), async (ops) => {
        const name = uniqueName();
        let storage = await backend.open(name, MODELS, [], SHAPE);
        let generation = await storage.beginBootstrap({
          schemaHash: HASH,
          lastSyncId: 10,
          groups: ['workspace'],
        });
        // What the app's own start saves: a bootstrap with no team groups, so none is loaded.
        const loaded = new Set<string>();
        await storage.finishBootstrap(generation);
        // Whether the saved state is `ready`: an unfinished bootstrap shows no team.
        let ready = true;
        let version = 10;
        for (const step of ops) {
          version += 1;
          if (step.kind === 'unfinished') {
            generation = await storage.beginBootstrap({
              schemaHash: HASH,
              lastSyncId: version,
              groups: ['workspace', ...step.teams.map((t) => `team:${TEAMS[t]}` as const)],
            });
            loaded.clear();
            for (const t of step.teams) loaded.add(TEAMS[t]);
            await storage.writeBootstrapRows(
              generation,
              step.rows.map((s) => ({ model: s.model, row: rowOf(s), archived: false })),
            );
            ready = false;
          } else if (step.kind === 'finish') {
            await storage.finishBootstrap(generation);
            ready = true;
          } else if (step.kind === 'stopped') {
            // A stopped load: its write is refused (another generation) and nothing is saved.
            const team = TEAMS[step.team];
            await expect(
              storage.writePartialRows('stopped-generation', {
                shape: SHAPE,
                teams: [team],
                version,
                through: version,
                rows: step.rows
                  .filter((s) => s.model !== 'Other')
                  .map((s) => ({ model: s.model, row: rowOf(s, team), archived: false })),
              }),
            ).rejects.toThrow();
          } else if (step.kind === 'reopen') {
            await storage.close();
            storage = await backend.open(name, MODELS, [], SHAPE);
          } else if (step.kind === 'clear') {
            await storage.clear();
            expect(await storage.readBytes()).toBeUndefined();
            // The app's next start: a bootstrap with no team groups, finished.
            generation = await storage.beginBootstrap({
              schemaHash: HASH,
              lastSyncId: version,
              groups: ['workspace'],
            });
            await storage.finishBootstrap(generation);
            loaded.clear();
            ready = true;
          } else if (step.kind === 'bootstrap') {
            generation = await storage.beginBootstrap({
              schemaHash: HASH,
              lastSyncId: version,
              groups: ['workspace', ...step.teams.map((t) => `team:${TEAMS[t]}` as const)],
            });
            loaded.clear();
            for (const t of step.teams) loaded.add(TEAMS[t]);
            await storage.writeBootstrapRows(
              generation,
              step.rows.map((s) => ({ model: s.model, row: rowOf(s), archived: false })),
            );
            await storage.finishBootstrap(generation);
            ready = true;
          } else if (step.kind === 'delta') {
            const changes: StoredChange[] = [
              ...step.upserts.map((s): StoredChange => ({
                kind: 'upsert',
                model: s.model,
                version,
                row: rowOf(s),
              })),
              ...step.deletes.map((s): StoredChange => ({
                kind: 'delete',
                model: s.model,
                version,
                id: `${s.model}-${s.n}`,
              })),
            ];
            await storage.applyChanges(generation, changes, version, [...loaded]);
          } else if (step.kind === 'partial') {
            const team = TEAMS[step.team];
            await storage.writePartialRows(generation, {
              shape: SHAPE,
              teams: [team],
              version,
              through: version,
              rows: step.rows
                .filter((s) => s.model !== 'Other')
                .map((s) => ({ model: s.model, row: rowOf(s, team), archived: false })),
            });
            loaded.add(team);
          } else {
            await storage.removeTeamRows(generation, {
              shape: SHAPE,
              teams: [TEAMS[step.team]],
              keep: step.keepMine ? ['user:me'] : [],
            });
            loaded.delete(TEAMS[step.team]);
          }
          expect(await storage.readBytes()).toEqual(await oracle(storage, loaded, ready));
        }
      }),
      // A seed of its own, so this property's cases don't follow those of the other suites.
      propertyParameters({ seed: 20261201, numRuns: 60 }),
    );
  });
});
