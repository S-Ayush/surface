/**
 * Activity lines of issue history entries (SPEC-011 §4.4, D9; PLAN-011 S6). The wording is
 * Linear's. The §4.4 table fixes: created, moved from A to B, self-assigned, assigned to B,
 * removed assignee, deleted, restored, automatically archived and automatically closed, and the
 * "via API" / "via MCP" suffix after the name. SPEC-012 words the other fields in the same style
 * and owns them (PLAN-012 S4b); until it does, they read as below.
 *
 * Names come from the entry (snapshotted when it was written, E16); only the actor's name is the
 * caller's, read from the replica by `actorId`.
 */
import type { HistoryActorKind, IssueHistoryKind } from './issue.js';
import { parseHistoryChanges } from './issue-history.js';
import { PRIORITIES } from './priority.js';

/** What the formatter reads of an entry. */
export interface ActivityEntry {
  readonly kind: IssueHistoryKind | (string & {});
  readonly actorKind: HistoryActorKind;
  readonly actorId: string | null;
  readonly changes: unknown;
}

/** "Ada", "Ada via API" or "Ada via MCP" (§4.4). */
export function activityActor(actorName: string, actorKind: HistoryActorKind): string {
  if (actorKind === 'api') return `${actorName} via API`;
  if (actorKind === 'mcp') return `${actorName} via MCP`;
  return actorName;
}

function names(labels: readonly { readonly name: string }[]): string {
  return labels.map((l) => l.name).join(', ');
}

function titles(attachments: readonly { readonly title: string }[]): string {
  return attachments.map((a) => a.title).join(', ');
}

/**
 * Names of the rows an M3 entry points at (ADR-0035: entries store ids only), read from what the
 * viewer can see. Undefined for a row they can't: the line then says nothing about it.
 */
export interface ActivityNames {
  /** `ENG-4`. */
  issue(id: string): string | undefined;
  cycle(id: string): string | undefined;
  project(id: string): string | undefined;
  milestone(id: string): string | undefined;
  /** The team key. */
  team(id: string): string | undefined;
}

const NO_NAMES: ActivityNames = {
  issue: () => undefined,
  cycle: () => undefined,
  project: () => undefined,
  milestone: () => undefined,
  team: () => undefined,
};

function field(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, name) : undefined;
}

/** The id of `{ id }`, or undefined. */
function refId(value: unknown): string | undefined {
  const id = field(value, 'id');
  return typeof id === 'string' ? id : undefined;
}

const PLANNING = {
  cycle: {
    noun: 'cycle',
    set: (name: string) => `moved to ${name}`,
    removed: (name: string) => `removed from ${name}`,
  },
  project: {
    noun: 'project',
    set: (name: string) => `added to project ${name}`,
    removed: (name: string) => `removed from project ${name}`,
  },
  milestone: {
    noun: 'milestone',
    set: (name: string) => `set the milestone to ${name}`,
    removed: (name: string) => `removed the milestone ${name}`,
  },
  parent: {
    noun: 'parent issue',
    set: (name: string) => `set the parent to ${name}`,
    removed: (name: string) => `removed the parent ${name}`,
  },
} as const;

function planningLines(changes: unknown, who: string, names: ActivityNames): string[] {
  return (['cycle', 'project', 'milestone', 'parent'] as const).flatMap((key) => {
    const change = field(changes, key);
    const to = field(change, 'to');
    if (to === undefined) return [];
    const words = PLANNING[key];
    const resolve = (id: string | undefined) =>
      id === undefined ? undefined : key === 'parent' ? names.issue(id) : names[key](id);
    if (to === null) {
      const gone = resolve(refId(field(change, 'from')));
      return [`${who} ${gone === undefined ? `removed the ${words.noun}` : words.removed(gone)}`];
    }
    const name = resolve(refId(to));
    if (name !== undefined) return [`${who} ${words.set(name)}`];
    const from = field(change, 'from');
    const had = from !== null && from !== undefined;
    return [`${who} ${had ? 'changed' : 'set'} the ${words.noun}`];
  });
}

function relationLine(entry: ActivityEntry, who: string, names: ActivityNames): string {
  const added = entry.kind === 'relation_added';
  const type = field(entry.changes, 'type');
  const source = field(entry.changes, 'side') === 'source';
  const other = refId(field(entry.changes, 'issue'));
  const name = other === undefined ? undefined : names.issue(other);
  const words =
    type === 'blocks'
      ? source
        ? 'blocking'
        : 'blocked by'
      : type === 'related'
        ? 'related'
        : type === 'duplicate'
          ? source
            ? 'duplicate of'
            : 'duplicate'
          : undefined;
  if (name === undefined || words === undefined) {
    return `${who} ${added ? 'added' : 'removed'} a relation`;
  }
  return `${who} ${added ? 'added' : 'removed'} ${words} ${name}`;
}

function priorityName(value: number): string {
  return PRIORITIES.find((p) => p.value === value)?.label ?? String(value);
}

/**
 * The lines of one entry, in field order: one per changed field of an `updated` entry, one for
 * every other kind. `actorName` is the actor's name (ignored for the system's own lines).
 */
export function activityLines(
  entry: ActivityEntry,
  actorName: string,
  resolve: ActivityNames = NO_NAMES,
): string[] {
  const who = activityActor(actorName, entry.actorKind);
  const system = entry.actorKind === 'system';
  switch (entry.kind) {
    case 'created':
      return [`${who} created the issue`];
    case 'deleted':
      return [`${who} deleted the issue`];
    case 'restored':
      return [`${who} restored the issue`];
    case 'archived':
      return [system ? 'Issue was automatically archived' : `${who} archived the issue`];
    case 'relation_added':
    case 'relation_removed':
      return [relationLine(entry, who, resolve)];
    case 'rolled_over': {
      const to = refId(field(field(entry.changes, 'cycle'), 'to'));
      const name = to === undefined ? undefined : resolve.cycle(to);
      return [`Issue was moved to ${name ?? 'the next cycle'}`];
    }
    case 'moved_team': {
      const team = field(entry.changes, 'team');
      const fromId = refId(field(team, 'from'));
      const toId = refId(field(team, 'to'));
      const from = fromId === undefined ? undefined : resolve.team(fromId);
      const to = toId === undefined ? undefined : resolve.team(toId);
      if (from !== undefined && to !== undefined) {
        return [`${who} moved the issue from ${from} to ${to}`];
      }
      return [`${who} moved the issue from ${from ?? 'another team'}`];
    }
    case 'updated':
      break;
    default:
      return [`${who} updated the issue`];
  }

  const changes = parseHistoryChanges(entry.changes);
  const lines: string[] = [];
  if (changes.title) lines.push(`${who} changed the title to ${changes.title.to}`);
  if (changes.status) {
    const { from, to } = changes.status;
    // The only status change the system makes is the auto-close job's (SPEC-015 §4.8).
    if (system) {
      lines.push(
        to.category === 'completed'
          ? 'Issue was automatically completed'
          : 'Issue was automatically closed',
      );
    } else if (from) lines.push(`${who} moved from ${from.name} to ${to.name}`);
    else lines.push(`${who} moved the issue to ${to.name}`);
  }
  if (changes.priority) {
    const to = changes.priority.to;
    lines.push(to === 0 ? `${who} removed priority` : `${who} set priority to ${priorityName(to)}`);
  }
  if (changes.assignee) {
    const to = changes.assignee.to;
    if (to === null) lines.push(`${who} removed assignee`);
    else if (to.id === entry.actorId) lines.push(`${who} self-assigned the issue`);
    else lines.push(`${who} assigned the issue to ${to.name}`);
  }
  if (changes.labels) {
    const added = 'added' in changes.labels ? changes.labels.added : changes.labels.to;
    const removed = 'removed' in changes.labels ? changes.labels.removed : [];
    if (added.length > 0) {
      lines.push(`${who} added ${added.length === 1 ? 'label' : 'labels'} ${names(added)}`);
    }
    if (removed.length > 0) {
      lines.push(`${who} removed ${removed.length === 1 ? 'label' : 'labels'} ${names(removed)}`);
    }
  }
  if (changes.estimate) {
    const to = changes.estimate.to;
    lines.push(to === null ? `${who} removed the estimate` : `${who} set the estimate to ${to}`);
  }
  if (changes.dueDate) {
    const to = changes.dueDate.to;
    lines.push(to === null ? `${who} removed the due date` : `${who} set the due date to ${to}`);
  }
  if (changes.description) lines.push(`${who} updated the description`);
  // SPEC-014 §6.3: titles as they were when the entry was written.
  if (changes.attachments) {
    const { added, removed } = changes.attachments;
    if (added.length > 0) {
      lines.push(
        `${who} added ${added.length === 1 ? 'attachment' : 'attachments'} ${titles(added)}`,
      );
    }
    if (removed.length > 0) {
      lines.push(
        `${who} removed ${removed.length === 1 ? 'attachment' : 'attachments'} ${titles(removed)}`,
      );
    }
  }
  lines.push(...planningLines(entry.changes, who, resolve));
  return lines.length > 0 ? lines : [`${who} updated the issue`];
}
