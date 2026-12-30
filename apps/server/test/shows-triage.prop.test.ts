// SPEC-042 §4.6, AC-4: the model `issue.list`, `count` and `groupBy` read hides Triage issues
// unless the filter or the scope names Triage, at any depth. The hiding model's SQL needs Postgres.
import { propertyParameters } from '@surface/config/properties';
import { showsTriage, type Filter } from '@surface/domain';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { HandlerContext } from '../src/executor/context.js';
import { listModel } from '../src/handlers/issues/list.js';
import { issueListHidingTriageModel, issueListModel } from '../src/handlers/issues/list-model.js';

const TRIAGE = '00000000-0000-4000-8000-000000000001';
const TODO = '00000000-0000-4000-8000-000000000002';
const STATUSES = [{ id: TRIAGE, name: 'Triage', category: 'triage' }];

const ctx = {
  actor: {
    kind: 'user',
    userId: 'u1',
    memberships: [],
    publicTeams: ['t'],
    syncGroups: [],
    teamScope: null,
  },
  tx: { select: () => ({ from: () => ({ where: () => Promise.resolve(STATUSES) }) }) },
} as unknown as HandlerContext;

const statusRef = fc.constantFrom(TRIAGE, TODO, 'triage', 'Triage', 'Todo');
const categoryName = fc.constantFrom('triage', 'unstarted', 'completed');
const op = fc.constantFrom('eq' as const, 'neq' as const);
const list = <T>(of: fc.Arbitrary<T>) => fc.array(of, { minLength: 1, maxLength: 2 });
const condition: fc.Arbitrary<Filter> = fc.oneof(
  fc.record({ field: fc.constant('status.category' as const), op, value: categoryName }),
  fc.record({
    field: fc.constant('status.category' as const),
    op: fc.constant('in' as const),
    value: list(categoryName),
  }),
  fc.record({ field: fc.constant('status' as const), op, value: statusRef }),
  fc.record({
    field: fc.constant('status' as const),
    op: fc.constant('in' as const),
    value: list(statusRef),
  }),
  fc.record({ field: fc.constant('parent' as const), op, value: fc.constant('ENG-1') }),
  fc.record({ field: fc.constant('priority' as const), op, value: fc.constant(1) }),
);
const { filter } = fc.letrec<{ filter: Filter }>((tie) => ({
  filter: fc.oneof(
    { depthSize: 'small', withCrossShrink: true },
    condition,
    fc.array(tie('filter'), { minLength: 1, maxLength: 3 }).map((and) => ({ and })),
    fc.array(tie('filter'), { minLength: 1, maxLength: 3 }).map((or) => ({ or })),
  ),
}));

/** §4.6 said the long way: some positive condition names Triage or a parent. */
function named(of: Filter): boolean {
  if ('and' in of) return of.and.some(named);
  if ('or' in of) return of.or.some(named);
  if (of.op !== 'eq' && of.op !== 'in') return false;
  if (of.field === 'parent') return true;
  if (of.field !== 'status' && of.field !== 'status.category') return false;
  const values = [of.value].flat().map((value) => String(value).toLowerCase());
  return values.includes('triage') || values.includes(TRIAGE);
}

describe('Triage issues in issue.list (SPEC-042 §4.6)', () => {
  it('AC-4 reads the hiding model exactly when nothing asks for them', async () => {
    const maybe = fc.option(filter, { nil: undefined });
    await fc.assert(
      fc.asyncProperty(maybe, maybe, async (chosen, scopeFilter) => {
        const asked = [chosen, scopeFilter].some((part) => part !== undefined && named(part));
        const model = await listModel(ctx, {}, { filter: chosen, scopeFilter });
        expect(model).toBe(asked ? issueListModel : issueListHidingTriageModel);
        // The client's lists decide with the same function.
        expect(showsTriage(chosen, STATUSES) || showsTriage(scopeFilter, STATUSES)).toBe(asked);
      }),
      propertyParameters({ numRuns: 500, seed: 42_006 }),
    );
  });
});
