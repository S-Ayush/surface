import { describe, expect, it } from 'vitest';
import { planIssueMove, type MoveFacts, type MoveLabel, type MoveStatus } from './issue-move.js';

const status = (id: string, name: string, category: MoveStatus['category'], position: string) => ({
  id,
  name,
  category,
  position,
});
const label = (id: string, name: string, teamId: string | null, group: string | null = null) =>
  ({ id, name, teamId, group }) satisfies MoveLabel;

const facts = (
  over: Partial<MoveFacts> = {},
  target: Partial<MoveFacts['target']> = {},
): MoveFacts => ({
  status: status('s', 'In Review', 'started', 'a0'),
  labels: [],
  estimate: null,
  ...over,
  target: {
    statuses: [
      status('t1', 'Todo', 'unstarted', 'a0'),
      status('t2', 'Doing', 'started', 'a1'),
      status('t3', 'in review', 'started', 'a2'),
    ],
    defaultStatusId: 't1',
    labels: [],
    estimate: { scale: 'fibonacci', allowZero: false, extended: false },
    ...target,
  },
});

describe('planning a team move (SPEC-031 §4)', () => {
  it('keeps the status of the same category and name, whatever the case', () => {
    expect(planIssueMove(facts())?.status.id).toBe('t3');
  });

  it('falls back to the first status of the same category', () => {
    const plan = planIssueMove(facts({ status: status('s', 'QA', 'started', 'a0') }));
    expect(plan?.status.id).toBe('t2');
  });

  it('falls back to the default status when the category is missing', () => {
    const plan = planIssueMove(facts({ status: status('s', 'Done', 'completed', 'a0') }));
    expect(plan?.status.id).toBe('t1');
  });

  it('has no plan for a team with no statuses', () => {
    expect(planIssueMove(facts({}, { statuses: [] }))).toBeUndefined();
  });

  it('keeps workspace labels, maps team labels by name and group, and drops the rest', () => {
    const plan = planIssueMove(
      facts(
        {
          labels: [
            label('w', 'Bug', null),
            label('a', 'API', 'eng'),
            label('b', 'Large', 'eng', 'Size'),
            label('c', 'Infra', 'eng'),
          ],
        },
        { labels: [label('x', 'api', 'des'), label('y', 'Large', 'des', 'Effort')] },
      ),
    );
    expect(plan?.labelIds).toEqual(['w', 'x']);
    expect(plan?.droppedLabels).toEqual(['Large', 'Infra']);
  });

  it('keeps an estimate that is valid on the target scale and clears one that is not', () => {
    expect(planIssueMove(facts({ estimate: 3 }))?.estimate).toBe(3);
    expect(planIssueMove(facts({ estimate: 4 }))?.estimate).toBeNull();
  });
});
