// A small workspace for the mention tests: made-up people, a public and a private team.
import type { ObjectPool } from '../../../packages/sync-client/src/pool.js';

const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;

export const MENTION_IDS = {
  ada: id(1),
  ben: id(2),
  gone: id(3),
  eng: id(10),
  secret: id(11),
  issue: id(20),
  secretIssue: id(21),
  project: id(30),
} as const;

export function mentionPool(pool: ObjectPool): ObjectPool {
  const put = (model: string, row: { id: string } & Record<string, unknown>) => {
    pool.applyBase([{ kind: 'upsert', model, row }]);
  };
  const user = (userId: string, displayName: string, name: string, active = true) => {
    put('User', { id: userId, displayName, name, active });
  };
  user(MENTION_IDS.ada, 'ada', 'Ada Vale');
  user(MENTION_IDS.ben, 'ben', 'Adam Ben');
  user(MENTION_IDS.gone, 'adrian', 'Adrian Gone', false);
  put('Team', { id: MENTION_IDS.eng, key: 'ENG', private: false });
  put('Team', { id: MENTION_IDS.secret, key: 'SEC', private: true });
  put('TeamMembership', {
    id: id(40),
    teamId: MENTION_IDS.secret,
    userId: MENTION_IDS.ada,
  });
  put('WorkflowStatus', {
    id: id(90),
    teamId: MENTION_IDS.eng,
    name: 'In Progress',
    category: 'started',
    color: 'blue',
  });
  const issue = (issueId: string, teamId: string, number: number, title: string) => {
    put('Issue', {
      id: issueId,
      teamId,
      statusId: id(90),
      number,
      title,
      deletedAt: null,
      archivedAt: null,
    });
  };
  issue(MENTION_IDS.issue, MENTION_IDS.eng, 4, 'Fix sign-in');
  issue(MENTION_IDS.secretIssue, MENTION_IDS.secret, 2, 'Plan the move');
  put('Project', {
    id: MENTION_IDS.project,
    name: 'Adoption',
    icon: null,
    color: 'teal',
    leadTeamId: MENTION_IDS.eng,
    deletedAt: null,
  });
  return pool;
}
