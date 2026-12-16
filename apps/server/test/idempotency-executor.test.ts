// SPEC-061 §4.7, PLAN-061 S1: a repeated `clientMutationId` through the real executor, on the
// scripted connection (no database). The first two tests are the two problems the slice fixes.
import { userActor, type Actor, type Role } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import {
  ACCESS_CHANGED_HINT,
  ACCESS_CHANGED_SKIPS_HINT,
  INPUT_REUSED_MESSAGE,
} from '../src/executor/idempotency-rules.js';
import { scriptedPool, skipExecutor, type Script } from './skip-fixtures.js';

const SEC = { teamId: 'sec', private: true };
const actor = (
  role: Role = 'member',
  memberships: readonly { teamId: string; private: boolean }[] = [],
): Actor => userActor({ userId: 'u1', role, memberships, sessionId: 's1' });

function setup(script: Script = {}) {
  const scripted = scriptedPool(script);
  const ran: string[][] = [];
  const executor = skipExecutor(scripted.pool, {
    issues: (_ctx, input: { issues: string[] }) => {
      ran.push(input.issues);
      return Promise.resolve({ done: input.issues, note: 'Security incident' });
    },
  });
  const call = (who: Actor, issues = ['ENG-1'], fields?: string[]) =>
    executor.execute('issue.skipFixture', { issues }, who, {
      clientMutationId: 'c1',
      ...(fields === undefined ? {} : { fields }),
    });
  return { scripted, ran, executor, call };
}

const omitted = {
  ok: true,
  resultOmitted: {
    reason: 'access_changed',
    hint: `${ACCESS_CHANGED_HINT} ${ACCESS_CHANGED_SKIPS_HINT}`,
  },
  replayed: true,
};

describe('a repeated clientMutationId (SPEC-061 §4.7)', () => {
  it('refuses the same id with different input instead of answering for the first change', async () => {
    const t = setup();
    await t.call(actor(), ['ENG-1']);
    const second = await t.call(actor(), ['ENG-2']);
    expect(second).toMatchObject({
      ok: false,
      error: { code: 'INVALID_INPUT', message: INPUT_REUSED_MESSAGE },
    });
    expect(t.ran).toEqual([['ENG-1']]);
  });

  it('shows nothing of the stored result once the caller has lost a private team', async () => {
    const t = setup({ memberships: () => [SEC] });
    await t.call(actor('member', [SEC]));
    const replay = await t.call(actor('member', []));
    expect(replay).toEqual(omitted);
    expect(JSON.stringify(replay)).not.toContain('Security incident');
    expect(t.ran).toHaveLength(1);
  });

  it('replays the same id and input without running again', async () => {
    const t = setup();
    const first = await t.call(actor());
    const again = await t.call(actor());
    expect(first).toMatchObject({ ok: true, result: { done: ['ENG-1'] } });
    expect(again).toMatchObject({ ok: true, replayed: true, result: { done: ['ENG-1'] } });
    expect(t.ran).toHaveLength(1);
  });

  it('does not count `fields` as input', async () => {
    const t = setup();
    await t.call(actor());
    expect(await t.call(actor(), ['ENG-1'], ['done'])).toMatchObject({ ok: true, replayed: true });
  });

  it.each([[undefined], [['done']], [['note']]])(
    'answers the same after access shrank whatever fields asks for: %j',
    async (fields) => {
      const t = setup({ memberships: () => [SEC] });
      await t.call(actor('member', [SEC]));
      expect(await t.call(actor(), ['ENG-1'], fields)).toEqual(omitted);
    },
  );

  it('refuses different input before it looks at access', async () => {
    const t = setup({ memberships: () => [SEC] });
    await t.call(actor('member', [SEC]));
    expect(await t.call(actor(), ['ENG-2'])).toMatchObject({
      ok: false,
      error: { message: INPUT_REUSED_MESSAGE },
    });
  });

  it('counts an Admin who is now a Member as lost access', async () => {
    const t = setup();
    await t.call(actor('admin'));
    expect(await t.call(actor('member'))).toEqual(omitted);
  });

  it('still replays when the caller has gained access', async () => {
    const t = setup();
    await t.call(actor());
    expect(await t.call(actor('admin', [SEC]))).toMatchObject({ ok: true, replayed: true });
  });

  it('remembers a team the change itself gave the caller, so losing it later hides the result', async () => {
    // The actor was built before the change; the database has the membership after it.
    const t = setup({ memberships: () => [SEC] });
    await t.call(actor('member', []));
    expect(t.scripted.idempotencyRow()?.visible_groups).toContain('team:sec');
    expect(await t.call(actor('member', []))).toEqual(omitted);
    expect(await t.call(actor('member', [SEC]))).toMatchObject({ ok: true, replayed: true });
  });

  it('remembers a team the change took away, so the retry hides the result', async () => {
    const t = setup({ memberships: () => [] });
    await t.call(actor('member', [SEC]));
    expect(await t.call(actor('member', []))).toEqual(omitted);
  });

  it('counts an entry from before the upgrade as lost access', async () => {
    const t = setup();
    await t.call(actor());
    t.scripted.forgetAccess();
    expect(await t.call(actor())).toEqual(omitted);
  });

  it('stores a hash for an ordinary operation, and none for a session-only one', async () => {
    const t = setup();
    await t.call(actor());
    expect(t.scripted.idempotencyRow()?.input_hash).toMatch(/^[0-9a-f]{64}$/);

    const secret = scriptedPool();
    await skipExecutor(secret.pool, {}).execute(
      'issue.secretSkipFixture',
      { issues: ['ENG-1'] },
      actor(),
      { clientMutationId: 'c2' },
    );
    expect(secret.idempotencyRow()).toBeDefined();
    expect(secret.idempotencyRow()?.input_hash).toBeNull();
  });

  it('adds the note about skipped items only for an operation that can skip', async () => {
    const scripted = scriptedPool();
    const executor = skipExecutor(scripted.pool, {});
    const run = (who: Actor) =>
      executor.execute('issue.plainSkippedFixture', {}, who, { clientMutationId: 'c3' });
    await run(actor('admin'));
    expect(await run(actor('member'))).toEqual({
      ok: true,
      resultOmitted: { reason: 'access_changed', hint: ACCESS_CHANGED_HINT },
      replayed: true,
    });
  });
});
