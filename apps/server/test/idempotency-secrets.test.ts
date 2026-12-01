// S9 security review L1: an operation whose output holds a link shown once (`secretOutput`) never
// has it stored for an idempotent replay (SPEC-001 §6.2: only the link's hash is stored), and a
// repeated `clientMutationId` is refused. The SQL around these runs in the existing idempotency
// integration test; new integration tests are held (plans README §6).
import { inviteCreate, userCreateResetLink, userSetRole } from '@surface/operations';
import { mutationOkSchema, skippedResultSchema } from '@surface/sync-protocol';
import { describe, expect, it } from 'vitest';
import { SurfaceError } from '../src/executor/errors.js';
import { checkReplayable, storedOutput } from '../src/executor/idempotency.js';
import { ME, ORIGIN, scriptedPool, skipExecutor } from './skip-fixtures.js';

const keysOf = (value: unknown): string[] =>
  typeof value === 'object' && value !== null ? Object.keys(value).sort() : [];
const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;

const OUTPUT = { url: 'https://s.example.com/invite/a-live-token', emailed: false };

describe('idempotency for outputs with a secret (S9 security review L1)', () => {
  it('flags the operations that return a link shown once', () => {
    expect(inviteCreate.secretOutput).toBeDefined();
    expect(userCreateResetLink.secretOutput).toBeDefined();
    expect(userSetRole.secretOutput).toBeUndefined();
  });

  it('stores nothing of their output, and an ordinary output whole', () => {
    expect(storedOutput(inviteCreate, OUTPUT)).toBeNull();
    expect(storedOutput(userCreateResetLink, OUTPUT)).toBeNull();
    expect(storedOutput(userSetRole, OUTPUT)).toBe(OUTPUT);
  });

  it('keeps a synced result to a fixed list of fields, and a skipped entry too', () => {
    // `client_mutations` stores each (clientId, seq) result for replays (SPEC-002 §4.4). Since
    // PLAN-022 S5 it also holds `skipped` (index, code, message, path: no output, no `issue`
    // reference). A new field in either list fails here and needs a security review (SPEC-022
    // §6.2 item 4): the lists below are the only things a stored result can carry.
    expect(Object.keys(mutationOkSchema.shape)).toEqual(['seq', 'status', 'lastSyncId', 'skipped']);
    expect(Object.keys(skippedResultSchema.shape)).toEqual(['index', 'code', 'message', 'path']);
  });

  it('stores exactly those fields for a skip, and nothing of the handler output or the reference', async () => {
    const scripted = scriptedPool();
    const executor = skipExecutor(scripted.pool, {
      issues: (ctx) => {
        ctx.skips.add(0, new SurfaceError('NOT_FOUND', 'Issue "SEC-1" not found.'), ['status']);
        return Promise.resolve({ done: ['SECRET-DONE'], note: 'SECRET-NOTE' });
      },
    });
    await executor.executeSynced('issue.skipFixture', { issues: ['SEC-1'] }, ME, ORIGIN);
    const [stored] = scripted.recorded;
    expect(keysOf(stored)).toEqual(['lastSyncId', 'seq', 'skipped', 'status']);
    const skipped = fieldOf(stored, 'skipped');
    expect(Array.isArray(skipped) ? keysOf(skipped[0]) : 'not a list').toEqual([
      'code',
      'index',
      'message',
      'path',
    ]);
    expect(JSON.stringify(stored)).not.toContain('SECRET');
  });

  it('does not run an operation with a secret and skips on the sync path: nothing of it is stored', async () => {
    // execute.ts refuses `secretOutput` before the handler runs (SPEC-060 §5.2), so neither the
    // link nor a skip beside it reaches `client_mutations`.
    const scripted = scriptedPool();
    let ran = false;
    const executor = skipExecutor(scripted.pool, {
      secret: (ctx) => {
        ran = true;
        ctx.skips.add(0, new SurfaceError('NOT_FOUND', 'gone'));
        return Promise.resolve({ url: 'https://s.example.com/invite/a-live-token' });
      },
    });
    const outcome = await executor.executeSynced(
      'issue.secretSkipFixture',
      { issues: ['ENG-1'] },
      ME,
      ORIGIN,
    );
    expect(ran).toBe(false);
    expect(outcome).toMatchObject({
      kind: 'result',
      result: { status: 'error', error: { code: 'INVALID_INPUT' } },
    });
    expect(JSON.stringify(scripted.recorded)).not.toContain('a-live-token');
    expect(scripted.recorded[0]).not.toHaveProperty('skipped');
  });

  it('stores nothing of the output of an operation with a secret and skips for an API replay', async () => {
    const scripted = scriptedPool();
    const executor = skipExecutor(scripted.pool, {
      secret: (ctx) => {
        ctx.skips.add(0, new SurfaceError('NOT_FOUND', 'gone'));
        return Promise.resolve({ url: 'https://s.example.com/invite/a-live-token' });
      },
    });
    const first = await executor.execute('issue.secretSkipFixture', { issues: ['ENG-1'] }, ME, {
      clientMutationId: 'cmid-secret',
    });
    // The caller gets the link once, with the skips...
    expect(first).toMatchObject({
      ok: true,
      result: { url: 'https://s.example.com/invite/a-live-token' },
    });
    // ...but the idempotency table holds null, never the link or the skipped list.
    expect(scripted.idempotencyStored).toEqual([null]);
    const replay = await executor.execute('issue.secretSkipFixture', { issues: ['ENG-1'] }, ME, {
      clientMutationId: 'cmid-secret',
    });
    expect(replay).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: 'The link was shown once. Create a new one.' },
    });
  });

  it('refuses their replay with what to do instead, and replays others', () => {
    expect(() => checkReplayable(inviteCreate)).toThrow(
      expect.objectContaining({
        code: 'CONFLICT',
        message:
          'This invite was already created, and its link is shown only once. Revoke it in Members and invite again.',
      }),
    );
    expect(() => checkReplayable(userCreateResetLink)).toThrow(
      expect.objectContaining({ code: 'CONFLICT' }),
    );
    expect(() => checkReplayable(userSetRole)).not.toThrow();
  });
});
