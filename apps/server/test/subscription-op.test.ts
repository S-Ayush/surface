// SPEC-040 AC-2 (§6; PLAN-040 S2): `subscription.set` writes only a change, under the issue's lock,
// and the client predicts the same row and its opposite call.
import { subscriptionId, type Actor } from '@surface/domain';
import { subscriptionSet, type OptimisticStore, type StoreRow } from '@surface/operations';
import { describe, expect, it } from 'vitest';
import type { HandlerContext } from '../src/executor/context.js';
import set from '../src/handlers/subscriptions/set.js';
import { notificationDb } from './support/notification-db.js';

const ISSUE = '0192f0c1-7e5a-7b3c-9d4e-0000000000b1';
const ADA = '0192f0c1-7e5a-7b3c-9d4e-0000000000ad';
const ACTOR: Actor = {
  kind: 'user',
  userId: ADA,
  role: 'member',
  groups: ['workspace', `user:${ADA}`],
  publicTeams: [],
  memberOf: [],
};

async function run(
  subscribed: boolean,
  rows: Record<string, unknown>[],
  creatorId = ADA,
  issue: Record<string, unknown> = {},
) {
  const m = notificationDb({
    issues: [{ id: ISSUE, creatorId, createdAt: new Date().toISOString(), ...issue }],
    subscriptions: rows,
  });
  const ctx = {
    actor: ACTOR,
    tx: m.db,
    repo: m.repo,
    refs: { issue: { id: ISSUE } },
  } as unknown as HandlerContext;
  const output = await set.run(ctx, subscriptionSet.input.parse({ issue: 'ENG-1', subscribed }));
  expect(m.statements[0]?.text).toMatch(/from "issues" .*for update$/);
  return { output, writes: m.writes };
}

describe('subscription.set', () => {
  it('writes nothing when the state already holds, as for a creator without a row', async () => {
    await expect(run(true, [])).resolves.toMatchObject({ writes: [] });
  });

  it('records an unsubscribe as an inactive row', async () => {
    const { writes, output } = await run(false, []);
    expect(output).toEqual({ issue: ISSUE, subscribed: false });
    expect(writes).toEqual([
      [
        'insert',
        'Subscription',
        {
          id: subscriptionId(ISSUE, ADA),
          userId: ADA,
          issueId: ISSUE,
          reason: 'manual',
          active: false,
        },
      ],
    ]);
  });

  it('refuses to subscribe to a deleted issue, and still unsubscribes from it', async () => {
    const deleted = { deletedAt: new Date().toISOString() };
    await expect(run(true, [], 'someone-else', deleted)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    await expect(run(false, [], ADA, deleted)).resolves.toMatchObject({
      output: { subscribed: false },
    });
  });

  it('flips the row it has', async () => {
    const { writes } = await run(true, [{ id: 's1', active: false }]);
    expect(writes).toEqual([['update', 'Subscription', 's1', { active: true }]]);
  });

  it('predicts the row, and undoes to the state before', () => {
    const rows: StoreRow[] = [];
    const store = {
      now: new Date('2026-12-30T12:00:00.000Z'),
      get: (model: string) =>
        model === 'User' ? { id: ADA } : { id: ISSUE, creatorId: ADA, assigneeId: null },
      find: () => rows,
      insert: (_model: string, row: StoreRow) => void rows.push(row),
    } as unknown as OptimisticStore;
    const input = { issue: ISSUE, subscribed: false };
    expect(subscriptionSet.inverse?.(input, store)).toEqual([
      { op: 'subscription.set', input: { issue: ISSUE, subscribed: true } },
    ]);
    expect(subscriptionSet.inverse?.({ ...input, subscribed: true }, store)).toEqual([]);
    subscriptionSet.optimistic?.(store, input);
    expect(rows).toMatchObject([
      { id: subscriptionId(ISSUE, ADA), reason: 'manual', active: false },
    ]);
  });
});
