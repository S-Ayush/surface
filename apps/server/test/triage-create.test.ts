// PLAN-042 S2, SPEC-042 AC-1, E-3, E-4: where a new issue lands with triage on. `issue.create`,
// `issue.bulkCreate`, sub-issues, the HTTP API, MCP and replayed offline mutations all run
// `createIssue`, so the rule is tested on it (in memory, `support/memory-issues.ts`).
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createIssue, type CreateIssueInput } from '../src/handlers/issues/core.js';
import { decideCycle } from '../src/handlers/issues/planning.js';
import { ADA_ACTOR, ADA_ID, memoryIssues, type MemoryIssues } from './support/memory-issues.js';

function world({
  triage = true,
  member = false,
  role = 'member',
}: { triage?: boolean; member?: boolean; role?: 'member' | 'admin' } = {}) {
  const m = memoryIssues();
  m.setEstimates(m.eng, { triageEnabled: triage });
  m.as({ ...ADA_ACTOR, role, memberOf: member ? [m.eng.id] : [] });
  return m;
}

const create = (m: MemoryIssues, extra: Partial<CreateIssueInput> = {}) =>
  createIssue(m.ctx, {
    id: randomUUID(),
    team: m.eng,
    teamRef: 'ENG',
    title: 'Fix login',
    assigneeId: null,
    labelIds: [],
    estimate: null,
    dueDate: null,
    creatorId: ADA_ID,
    ...extra,
  });

describe('issue.create with triage on (AC-1)', () => {
  it.each([
    ['a non-member', 'member' as const],
    ['an Admin who is not a member', 'admin' as const],
  ])('files the issue of %s into Triage', async (_who, role) => {
    const m = world({ role });
    const row = await create(m);
    expect(row.statusId).toBe(m.status(m.eng, 'Triage').id);
    expect(m.events[0]).toMatchObject({ type: 'issue.created', data: { triage: true } });
  });

  it('accepts Triage named, and refuses any other status', async () => {
    const m = world();
    const triage = m.status(m.eng, 'Triage').id;
    await expect(create(m, { statusId: triage })).resolves.toMatchObject({ statusId: triage });
    await expect(create(m, { statusId: m.status(m.eng, 'Todo').id })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: 'New issues for ENG go to Triage first. Leave the status out.',
    });
  });

  it("keeps a member's choice, and lets a member file into Triage", async () => {
    const m = world({ member: true });
    expect((await create(m)).statusId).toBe(m.eng.defaultStatusId);
    expect(m.events[0]?.data).not.toHaveProperty('triage');
    const triage = m.status(m.eng, 'Triage').id;
    expect((await create(m, { statusId: triage })).statusId).toBe(triage);
  });

  it('refuses Triage while it is off (E-4)', async () => {
    const m = world({ triage: false, member: true });
    await expect(create(m, { statusId: m.status(m.eng, 'Triage').id })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: 'Triage is off for ENG. Turn it on in team settings, or pick another status.',
    });
  });

  it('leaves a non-member on the default status while triage is off', async () => {
    const m = world({ triage: false });
    expect((await create(m)).statusId).toBe(m.eng.defaultStatusId);
  });
});

describe('cycles and Triage (INV-14)', () => {
  const team = { cycleAutoAddStarted: true, cycleAutoAddCompleted: true };
  const facts = { team, teamCycles: [], previousCategory: 'started' as const };

  it('refuses a cycle on a Triage issue', () => {
    expect(() => decideCycle({ ...facts, category: 'triage', input: { cycleId: 'c1' } })).toThrow(
      'Accept this issue before adding it to a cycle.',
    );
  });

  it('takes the cycle away on the way into Triage, even with no cycles listed', () => {
    const decision = decideCycle({ ...facts, category: 'triage', input: {} });
    expect(decision.cycleRule?.(undefined)).toBeNull();
  });
});
