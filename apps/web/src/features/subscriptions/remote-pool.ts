// The replica with the looked-up issues added, for the Subscribed tab's list and board only
// (SPEC-040 §7): they group, order and filter like replica rows. Nothing is written to the store.
// A summary has no project, cycle or parent, and no status colour or order, so those are filled in.
import { STATUS_CATEGORY_COLORS } from '@surface/domain';
import { Issue, Label, Team, User, WorkflowStatus } from '@surface/domain/model';
import type { IssueSummary } from '@surface/operations';
import type { ReadonlyPool } from '@surface/sync-client';

type Row = { readonly id: string };

/** The rows a summary needs that `pool` lacks, by model. */
export function remoteRows(pool: ReadonlyPool, summaries: readonly IssueSummary[]) {
  const issues = new Map<string, Row>();
  const teams = new Map<string, Row>();
  const statuses = new Map<string, Row>();
  const labels = new Map<string, Row>();
  const users = new Map<string, Row>();
  for (const summary of summaries) {
    if (pool.get(Issue, summary.id) !== undefined) continue;
    const number = Number(summary.identifier.slice(summary.identifier.lastIndexOf('-') + 1));
    issues.set(summary.id, {
      ...summary,
      number,
      statusId: summary.status.id,
      assigneeId: summary.assignee?.id ?? null,
      creatorId: summary.creator.id,
      labelIds: summary.labels.map((label) => label.id),
      projectId: null,
      cycleId: null,
      projectMilestoneId: null,
      parentId: null,
    } as Row);
    if (pool.get(Team, summary.teamId) === undefined) {
      teams.set(summary.teamId, {
        id: summary.teamId,
        key: summary.teamKey,
        estimateScale: 'off',
        estimateExtended: false,
        estimateAllowZero: false,
      } as Row);
    }
    const { status } = summary;
    if (pool.get(WorkflowStatus, status.id) === undefined) {
      statuses.set(status.id, {
        ...status,
        teamId: summary.teamId,
        position: 0,
        color: STATUS_CATEGORY_COLORS[status.category],
      } as Row);
    }
    for (const label of summary.labels) {
      if (pool.get(Label, label.id) === undefined) {
        labels.set(label.id, { ...label, teamId: summary.teamId, isGroup: false } as Row);
      }
    }
    for (const person of [summary.assignee, summary.creator]) {
      if (person !== null && pool.get(User, person.id) === undefined) {
        users.set(person.id, {
          id: person.id,
          name: person.name,
          displayName: person.name,
          avatarFileId: null,
        } as Row);
      }
    }
  }
  return new Map<unknown, ReadonlyMap<string, Row>>([
    [Issue, issues],
    [Team, teams],
    [WorkflowStatus, statuses],
    [Label, labels],
    [User, users],
  ]);
}

export function withRemote(pool: ReadonlyPool, summaries: readonly IssueSummary[]): ReadonlyPool {
  if (summaries.length === 0) return pool;
  const extra = remoteRows(pool, summaries);
  const rows = {
    get: (model: never, id: string): unknown => pool.get(model, id) ?? extra.get(model)?.get(id),
    all: (model: never): unknown[] => [...pool.all(model), ...(extra.get(model)?.values() ?? [])],
  };
  return {
    get models() {
      return pool.models;
    },
    onRowChange: (listener) => pool.onRowChange(listener),
    model: (name) => pool.model(name),
    count: (model) => pool.count(model),
    findBy: (model: never, field: string, value: never) => pool.findBy(model, field, value),
    ref: (instance, name) => pool.ref(instance, name),
    backRef: (instance, name) => pool.backRef(instance, name),
    get: rows.get as ReadonlyPool['get'],
    all: rows.all as ReadonlyPool['all'],
  };
}
