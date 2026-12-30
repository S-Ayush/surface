// An in-memory `TemplateAccess` and repo: one public team ENG and one private team SEC.
import type {
  TemplateAccess,
  TemplateLabel,
  TemplateRepo,
  TemplateRow,
} from '../src/handlers/templates/core.js';

export const ids = {
  eng: '0192f0c1-7e5a-7b3c-9d4e-000000000001',
  sec: '0192f0c1-7e5a-7b3c-9d4e-000000000002',
  ana: '0192f0c1-7e5a-7b3c-9d4e-000000000003',
  sam: '0192f0c1-7e5a-7b3c-9d4e-000000000004',
  engTodo: '0192f0c1-7e5a-7b3c-9d4e-000000000005',
  engTriage: '0192f0c1-7e5a-7b3c-9d4e-000000000006',
  secTodo: '0192f0c1-7e5a-7b3c-9d4e-000000000007',
  secLabel: '0192f0c1-7e5a-7b3c-9d4e-000000000008',
  platform: '0192f0c1-7e5a-7b3c-9d4e-000000000009',
  web: '0192f0c1-7e5a-7b3c-9d4e-000000000010',
  area: '0192f0c1-7e5a-7b3c-9d4e-000000000011',
  secret: '0192f0c1-7e5a-7b3c-9d4e-000000000012',
  open: '0192f0c1-7e5a-7b3c-9d4e-000000000013',
  engIssue: '0192f0c1-7e5a-7b3c-9d4e-000000000014',
  secIssue: '0192f0c1-7e5a-7b3c-9d4e-000000000015',
  oldStatus: '0192f0c1-7e5a-7b3c-9d4e-000000000016',
  gone: '0192f0c1-7e5a-7b3c-9d4e-000000000017',
} as const;

const estimate = { scale: 'linear' as const, extended: false, allowZero: false };

export function templateMemory() {
  const rows = new Map<string, TemplateRow>();
  const label = (id: string, teamId: string | null, parentId: string | null): TemplateLabel => ({
    id,
    teamId,
    parentId,
    isGroup: false,
    archived: false,
    groupExclusive: parentId !== null,
  });
  const labels = [
    label(ids.secLabel, ids.sec, null),
    label(ids.web, null, ids.area),
    label(ids.platform, null, ids.area),
  ];
  const ok = <T>(value: T) => Promise.resolve(value);
  const statuses = new Map<string, { teamId: string; category: 'unstarted' | 'triage' }>([
    [ids.engTodo, { teamId: ids.eng, category: 'unstarted' }],
    [ids.engTriage, { teamId: ids.eng, category: 'triage' }],
    [ids.secTodo, { teamId: ids.sec, category: 'unstarted' }],
  ]);
  const projects = new Map<string, { leadTeamId: string; leadPrivate: boolean }>([
    [ids.open, { leadTeamId: ids.eng, leadPrivate: false }],
    [ids.secret, { leadTeamId: ids.sec, leadPrivate: true }],
  ]);
  const access: TemplateAccess = {
    lockTeam: (teamId) =>
      ok(
        [
          { id: ids.eng, key: 'ENG', private: false, estimate },
          { id: ids.sec, key: 'SEC', private: true, estimate },
        ].find((team) => team.id === teamId),
      ),
    teamTemplates: (teamId) => ok([...rows.values()].filter((r) => r.teamId === teamId)),
    lockTemplate: (id) => ok(rows.get(id)),
    status: (id) =>
      ok(
        id === ids.oldStatus
          ? { teamId: ids.eng, category: 'unstarted' as const, archived: true }
          : statuses.get(id),
      ),
    labels: (wanted) => ok(labels.filter((l) => wanted.includes(l.id))),
    isMember: (teamId, userId) => ok(teamId === ids.sec && userId === ids.sam),
    project: (id) =>
      ok(
        id === ids.gone
          ? { leadTeamId: ids.eng, leadPrivate: false, deleted: true }
          : projects.get(id),
      ),
    mentionHome: (kind, id) => {
      if (kind === 'project') {
        const project = projects.get(id);
        return ok(project && { teamId: project.leadTeamId, private: project.leadPrivate });
      }
      if (id === ids.engIssue) return ok({ teamId: ids.eng, private: false });
      return ok(id === ids.secIssue ? { teamId: ids.sec, private: true } : undefined);
    },
  };
  const at = new Date('2026-12-30T10:00:00.000Z');
  const repo: TemplateRepo = {
    insert: (_model, row) => {
      rows.set(String(row['id']), { ...row, createdAt: at, updatedAt: at } as TemplateRow);
      return ok(undefined);
    },
    update: (_model, id, patch) => {
      const before = rows.get(id);
      if (before !== undefined) rows.set(id, { ...before, ...patch });
      return ok(undefined);
    },
    deleteWhere: (_model, _field, wanted) => {
      for (const id of wanted) rows.delete(id);
      return ok(undefined);
    },
  };
  return { access, repo, rows };
}
