// SPEC-040 E-13, §7 (PLAN-040 S6): the server's answer for rows the replica cannot describe.
import { describe, expect, it } from 'vitest';
import type { InboxApi } from '../src/features/inbox/inbox-api.js';
import { RemoteRecords } from '../src/features/inbox/remote-records.js';

const node = (id: string) => ({
  id,
  issue: {
    identifier: 'OPS-8',
    teamKey: 'OPS',
    title: 'Elsewhere',
    status: { name: 'Todo', category: 'unstarted' },
  },
  project: null,
  document: null,
});

function answering(...results: Awaited<ReturnType<InboxApi['list']>>[]) {
  const asked: string[][] = [];
  const api: InboxApi = {
    list: (ids) => {
      asked.push([...ids]);
      return Promise.resolve(results.shift() ?? { ok: true, result: { nodes: [] } });
    },
  };
  return { api, asked };
}

const records = () => new RemoteRecords();
const rows = (...ids: string[]) => ids.map((id) => ({ id, stamp: 'a' }));
const answer = (...ids: string[]) =>
  ({ ok: true, result: { nodes: ids.map(node) } }) as unknown as Awaited<
    ReturnType<InboxApi['list']>
  >;

describe('records the replica lacks', () => {
  it('keeps what the server describes and hides what it leaves out', async () => {
    const { api } = answering(answer('n1'));
    const remote = records();
    await remote.load(rows('n1', 'n2'), api);

    expect(remote.get('n1')).toMatchObject({ kind: 'issue', identifier: 'OPS-8', local: false });
    expect(remote.get('n2')).toEqual({ kind: 'hidden' });
    expect(remote.missing(rows('n1', 'n2', 'n3'))).toEqual(rows('n3'));
    expect(remote.missing([{ id: 'n1', stamp: 'b' }])).toHaveLength(1);
  });

  it('asks in chunks of 100', async () => {
    const { api, asked } = answering();
    await records().load(rows(...Array.from({ length: 120 }, (_, i) => `n${i}`)), api);
    expect(asked.map((ids) => ids.length)).toEqual([100, 20]);
  });

  it('forgets a title once it must be asked again', async () => {
    const remote = records();
    await remote.load(rows('n1'), answering(answer('n1')).api);
    remote.forget('n1');
    expect(remote.get('n1')).toBeUndefined();
  });

  it('records a failed request and clears it when a later one succeeds', async () => {
    const remote = records();
    const { api } = answering(
      { ok: false, error: { code: 'INTERNAL', message: 'no' } } as never,
      answer('n1'),
    );
    await remote.load(rows('n1'), api);
    expect([remote.failed, remote.get('n1')]).toEqual([true, undefined]);
    await remote.load(rows('n1'), api);
    expect([remote.failed, remote.get('n1')?.kind]).toEqual([false, 'issue']);
  });
});
