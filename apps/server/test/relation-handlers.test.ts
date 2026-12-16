// PLAN-030: a relation write locks both issue rows FOR UPDATE, in ascending id, before anything
// is written (SPEC-030 §4.3).
import { describe, expect, it, vi } from 'vitest';
import type { HandlerContext } from '../src/executor/context.js';
import * as lifecycle from '../src/issues/lifecycle.js';
import { RELATION_HANDLERS } from '../src/handlers/relations/index.js';

vi.mock('../src/issues/lifecycle.js', () => ({ lockIssueForWrite: vi.fn() }));

const LOW = '01930000-0000-7000-8000-000000000001';
const HIGH = '01930000-0000-7000-8000-000000000002';

async function locksOf(name: string, issue: string, target: string) {
  const calls: { id: string; mode: unknown }[] = [];
  vi.mocked(lifecycle.lockIssueForWrite).mockImplementation((_tx, id, _ctx, mode) => {
    calls.push({ id, mode });
    return Promise.reject(new Error('stop after recording'));
  });
  const found = RELATION_HANDLERS.find((h) => h.op.name === name);
  if (found === undefined) throw new Error(`no handler for ${name}`);
  const ctx = {
    actor: { kind: 'user' },
    tx: {},
    refs: { issue: { id: issue }, target: { id: target } },
  } as unknown as HandlerContext;
  const input = found.op.input.parse({ issue, type: 'blocks', target });
  await (found.run as (ctx: HandlerContext, input: unknown) => Promise<unknown>)(ctx, input).catch(
    () => undefined,
  );
  return calls;
}

describe.each(['relation.create', 'relation.delete'])('%s', (name) => {
  it.each([
    ['the named issue has the lower id', LOW, HIGH],
    ['the named issue has the higher id', HIGH, LOW],
  ])('locks the lower id first, in edit mode, when %s', async (_case, issue, target) => {
    expect((await locksOf(name, issue, target))[0]).toEqual({ id: LOW, mode: 'edit' });
  });

  it('refuses a link from an issue to itself before taking any lock', async () => {
    expect(await locksOf(name, LOW, LOW)).toEqual([]);
  });
});
