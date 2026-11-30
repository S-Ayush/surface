// PLAN-021 S10, SPEC-021 AC-18: whatever mix of bootstrap, delta, partial write and removal a
// replica sees, its reported sizes equal an independent recount of the rows it stores, on every
// backend. The oracle measures stored rows with a `TextEncoder` and its own team rule, not with
// the code under test.
//
// Left out on purpose (undecided, PLAN-021 S10 "As built"): the removal of a team that leaves an
// issue in place because a `user:` group keeps it while its stored `groups` still name the team.
// Rows here hold either the team group or a user group, never both, and removals keep nothing.
import fc from 'fast-check';
import { afterAll, describe, expect, it } from 'vitest';
import type { IssueShape, StoredChange, SyncStorage } from '../src/storage/types.js';
import { PROPERTY_SEED, propertyParameters } from './support/fc.js';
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
type Held = 'team' | 'user' | 'none';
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
  held: fc.constantFrom<Held>('team', 'user', 'none'),
  title: fc.constantFrom('', 'plain', 'é', '🚀', '\uD800', 'x'.repeat(40)),
});

/** A row for `spec`: an Other row has no team; the others carry `teamId` and one kind of group. */
function rowOf(s: Spec, team = TEAMS[s.team]): Record<string, unknown> & { id: string } {
  const id = `${s.model}-${s.n}`;
  if (s.model === 'Other') return { id, title: s.title };
  const base = { id, teamId: team, issueId: `Task-${s.n}`, title: s.title };
  if (s.held === 'team') return { ...base, groups: [`team:${team}`] };
  if (s.held === 'user') return { ...base, groups: ['user:me'] };
  return base;
}

type Op =
  | { kind: 'bootstrap'; rows: Spec[] }
  | { kind: 'delta'; upserts: Spec[]; deletes: Spec[] }
  | { kind: 'partial'; team: 0 | 1; rows: Spec[] }
  | { kind: 'remove'; team: 0 | 1 };

const op: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ kind: fc.constant('bootstrap' as const), rows: fc.array(spec, { maxLength: 8 }) }),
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
  fc.record({ kind: fc.constant('remove' as const), team: fc.constantFrom<0 | 1>(0, 1) }),
);

/** The sizes a recount of the stored rows gives, by the spec's rules, measured independently. */
async function oracle(storage: SyncStorage) {
  let storedBytes = 0;
  const teamBytes: Record<string, number> = {};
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
      if (counted) teamBytes[team] = (teamBytes[team] ?? 0) + bytes;
    }
  }
  return { storedBytes, teamBytes };
}

afterAll(closePorts);

describe.each(BACKENDS)('$name storage, replica sizes as a property', (backend) => {
  it('equal a recount of the stored rows after every write', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(op, { minLength: 1, maxLength: 12 }), async (ops) => {
        const storage = await backend.open(uniqueName(), MODELS, [], SHAPE);
        let generation = await storage.beginBootstrap({
          schemaHash: HASH,
          lastSyncId: 10,
          groups: ['workspace'],
        });
        let version = 10;
        for (const step of ops) {
          version += 1;
          if (step.kind === 'bootstrap') {
            generation = await storage.beginBootstrap({
              schemaHash: HASH,
              lastSyncId: version,
              groups: ['workspace'],
            });
            await storage.writeBootstrapRows(
              generation,
              step.rows.map((s) => ({ model: s.model, row: rowOf(s), archived: false })),
            );
            await storage.finishBootstrap(generation);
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
            await storage.applyChanges(generation, changes, version);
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
          } else {
            await storage.removeTeamRows(generation, {
              shape: SHAPE,
              teams: [TEAMS[step.team]],
              keep: [],
            });
          }
          expect(await storage.readBytes()).toEqual(await oracle(storage));
        }
      }),
      propertyParameters({ seed: PROPERTY_SEED, numRuns: 40 }),
    );
  });
});
