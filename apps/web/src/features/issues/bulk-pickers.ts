// What a property picker offers and sends for a selection of issues (SPEC-022 §3.2, PLAN-022 S15).
// Pure, like `issue-pickers.ts`: the keys `S P A I L Shift+E Shift+D`, `Mod+K`'s property commands
// and the anchored pickers all ask here, so they offer the same options and send the same
// `issue.bulkUpdate` patches. A **mixed** value shows no check (keyboard) or "Mixed" (mouse).
import { formatEstimate, estimateValues, type EstimateConfig } from '@surface/domain';
import type { PropertyPickerOption } from '@surface/ui';
import type { BulkPatch } from './bulk-dispatch.js';
import type { ComposerTeam, ComposerWorld } from './composer-model.js';
import type { IssueFacts } from './issue-pickers.js';
import {
  assigneeOptions,
  estimateOptions,
  labelChange,
  labelOptions,
  NONE,
  priorityOptions,
  statusOptions,
} from './picker-options.js';

export const MIXED_LABEL = 'Mixed';
export const NO_COMMON_STATUS =
  'These issues are in teams with no status in common. Select issues of one team to change their status.';
export const DIFFERENT_SCALES =
  "These issues' teams use different estimate scales. Select issues of one team to set an estimate.";
export const RENAME_ONE_AT_A_TIME = 'Rename works on one issue at a time.';

/** "Change status of 12 issues…", the title of a selection's picker (SPEC-022 §3.2). */
export const bulkTitle = (verb: string, count: number) =>
  `${verb} of ${count} ${count === 1 ? 'issue' : 'issues'}…`;

export type BulkPickerSpec =
  | {
      readonly kind: 'status' | 'priority' | 'assignee' | 'estimate';
      readonly mode: 'single';
      readonly label: string;
      /** The value every issue has; null when they differ (no check, "Mixed"). */
      readonly value: string | null;
      readonly mixed: boolean;
      readonly options: PropertyPickerOption[];
    }
  | {
      readonly kind: 'labels';
      readonly mode: 'multi';
      readonly label: string;
      readonly options: PropertyPickerOption[];
      /** Per label: on every issue, on some, on none (tri-state). */
      readonly states: Readonly<Record<string, 'all' | 'some' | 'none'>>;
    }
  | {
      readonly kind: 'dueDate';
      readonly mode: 'date';
      readonly label: string;
      readonly mixed: boolean;
    }
  /** Nothing to offer, and why (shown in place of the picker). */
  | { readonly kind: 'unavailable'; readonly message: string };

export type BulkPickerKind = 'status' | 'priority' | 'assignee' | 'labels' | 'estimate' | 'dueDate';

const BULK_KINDS: readonly string[] = [
  'status',
  'priority',
  'assignee',
  'labels',
  'estimate',
  'dueDate',
];

/** The property pickers that work on a selection (project, cycle and the relations don't yet). */
export const isBulkKind = (kind: string): kind is BulkPickerKind => BULK_KINDS.includes(kind);

const sameConfig = (a: EstimateConfig, b: EstimateConfig): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

/** The value all of `values` share, or `null` when they differ (or there are none). */
function common<T>(values: readonly T[]): T | null {
  const [first, ...rest] = values;
  if (first === undefined) return null;
  return rest.every((v) => v === first) ? first : null;
}

const teamsOf = (world: ComposerWorld, facts: readonly IssueFacts[]): ComposerTeam[] => {
  const ids = [...new Set(facts.map((f) => f.teamId))];
  return ids.flatMap((id) => world.teams.filter((t) => t.id === id));
};

/**
 * Statuses of one team: that team's. Several teams: the statuses whose **name and category** exist
 * in every team, sent by name; none shared gives the message. Triage and Duplicate are excluded.
 */
function sharedStatusOptions(
  world: ComposerWorld,
  teams: readonly ComposerTeam[],
): PropertyPickerOption[] {
  const [first, ...rest] = teams;
  if (first === undefined) return [];
  if (rest.length === 0) return statusOptions(world.statuses, first.id);
  const key = (s: { name: string; category: string }) =>
    `${s.category}\u0000${s.name.toLowerCase()}`;
  const perTeam = teams.map((team) => {
    const options = statusOptions(world.statuses, team.id);
    const byId = new Map(world.statuses.filter((s) => s.teamId === team.id).map((s) => [s.id, s]));
    return options.flatMap((option) => {
      const status = byId.get(option.id);
      return status === undefined ? [] : [{ option, key: key(status) }];
    });
  });
  const firstList = perTeam[0] ?? [];
  const shared = firstList.filter((entry) =>
    perTeam.every((list) => list.some((other) => other.key === entry.key)),
  );
  return shared.map(({ option }, index) => ({
    // Sent by name: the server picks each issue's own team's status of that name.
    id: option.label,
    label: option.label,
    ...(index < 9 ? { quickKey: String(index + 1) } : {}),
  }));
}

export function bulkPickerSpec(
  kind: BulkPickerKind,
  world: ComposerWorld,
  facts: readonly IssueFacts[],
): BulkPickerSpec {
  const teams = teamsOf(world, facts);
  if (facts.length === 0 || teams.length === 0) {
    return { kind: 'unavailable', message: 'Select issues to change them.' };
  }
  switch (kind) {
    case 'status': {
      const options = sharedStatusOptions(world, teams);
      if (options.length === 0) return { kind: 'unavailable', message: NO_COMMON_STATUS };
      const value = common(facts.map((f) => f.statusId));
      const name = teams.length > 1 ? undefined : value;
      return {
        kind,
        mode: 'single',
        label: 'Change status',
        value: name ?? null,
        mixed: name === null || name === undefined,
        options,
      };
    }
    case 'priority': {
      const value = common(facts.map((f) => String(f.priority)));
      return {
        kind,
        mode: 'single',
        label: 'Set priority',
        value,
        mixed: value === null,
        options: priorityOptions(),
      };
    }
    case 'assignee': {
      // Offered to every selected issue: a private team's issue only to its members (the server
      // does not check, E4).
      const lists = teams.map((team) =>
        assigneeOptions(world.users, team, world.members[team.id] ?? [], world.me),
      );
      const [first = [], ...rest] = lists;
      const options = first.filter((option) =>
        rest.every((list) => list.some((o) => o.id === option.id)),
      );
      const value = common(facts.map((f) => f.assigneeId ?? NONE));
      return {
        kind,
        mode: 'single',
        label: 'Assign to',
        value,
        mixed: value === null,
        options,
      };
    }
    case 'labels': {
      const [one, ...more] = teams;
      // A team's labels only for a one-team selection; otherwise the workspace's.
      const options =
        one !== undefined && more.length === 0
          ? labelOptions(
              world.labels,
              one.id,
              facts.flatMap((f) => f.labelIds),
            )
          : labelOptions(
              world.labels.filter((l) => l.teamId === null),
              '',
              facts.flatMap((f) => f.labelIds),
            );
      const states: Record<string, 'all' | 'some' | 'none'> = {};
      for (const option of options) {
        const has = facts.filter((f) => f.labelIds.includes(option.id)).length;
        states[option.id] = has === 0 ? 'none' : has === facts.length ? 'all' : 'some';
      }
      return { kind, mode: 'multi', label: 'Change labels', options, states };
    }
    case 'estimate': {
      const [first, ...rest] = teams;
      if (first === undefined || !rest.every((t) => sameConfig(t.estimate, first.estimate))) {
        return { kind: 'unavailable', message: DIFFERENT_SCALES };
      }
      const options = estimateOptions(first.estimate);
      if (options.length === 0) {
        return {
          kind: 'unavailable',
          message: `${first.key} doesn't use estimates. Turn them on in team settings.`,
        };
      }
      const value = common(facts.map((f) => (f.estimate === null ? NONE : String(f.estimate))));
      return { kind, mode: 'single', label: 'Set estimate', value, mixed: value === null, options };
    }
    case 'dueDate':
      return {
        kind,
        mode: 'date',
        label: 'Set due date',
        mixed: common(facts.map((f) => f.dueDate)) === null,
      };
  }
}

/** The check shown in a picker: a mixed value has none. */
export const checkedOption = (spec: BulkPickerSpec): string | null =>
  spec.kind !== 'unavailable' && spec.mode === 'single' ? spec.value : null;

/**
 * The patches for choosing option `id` in a single-value picker, in the order of `facts`: one for
 * each issue the choice changes (a change to nothing writes nothing, and `Assign to me` leaves an
 * issue that is already mine unchanged). The identifier of an issue is the patch's `issue`.
 */
export function bulkSingleChoice(
  kind: 'status' | 'priority' | 'assignee' | 'estimate',
  facts: readonly IssueFacts[],
  id: string,
  options: { readonly byName?: boolean } = {},
): BulkPatch[] {
  const patches: BulkPatch[] = [];
  for (const f of facts) {
    switch (kind) {
      case 'status':
        // By name across teams (the id is another team's); by id for one team, unless unchanged.
        if (options.byName === true || id !== f.statusId) patches.push({ issue: f.id, status: id });
        break;
      case 'priority': {
        const priority = Number(id);
        if (Number.isInteger(priority) && priority !== f.priority) {
          patches.push({ issue: f.id, priority });
        }
        break;
      }
      case 'assignee': {
        const assignee = id === NONE ? null : id;
        if (assignee !== f.assigneeId) patches.push({ issue: f.id, assignee });
        break;
      }
      case 'estimate': {
        const estimate = id === NONE ? null : Number(id);
        if (estimate !== null && !Number.isFinite(estimate)) break;
        if (estimate !== f.estimate) patches.push({ issue: f.id, estimate });
        break;
      }
    }
  }
  return patches;
}

/**
 * Toggling labels applies to all: the difference between what the picker opened with (`opened`,
 * labels on every issue) and what it closed with, per issue, as one patch each (INV-07: the
 * server replaces within an exclusive group). A label an issue has or lacks already is left out.
 */
export function bulkLabelChoice(
  facts: readonly IssueFacts[],
  opened: readonly string[],
  chosen: readonly string[],
  /** Labels only some issues had that were toggled: unchecked now means remove them. */
  resolved: readonly string[] = [],
): BulkPatch[] {
  const cleared = resolved.filter((id) => !chosen.includes(id));
  const toggles = labelChange([...opened, ...cleared], chosen);
  if (toggles === undefined) return [];
  const patches: BulkPatch[] = [];
  for (const f of facts) {
    const addLabels = toggles.addLabels?.filter((id) => !f.labelIds.includes(id)) ?? [];
    const removeLabels = toggles.removeLabels?.filter((id) => f.labelIds.includes(id)) ?? [];
    if (addLabels.length === 0 && removeLabels.length === 0) continue;
    patches.push({
      issue: f.id,
      ...(addLabels.length === 0 ? {} : { addLabels }),
      ...(removeLabels.length === 0 ? {} : { removeLabels }),
    });
  }
  return patches;
}

export function bulkDueDate(facts: readonly IssueFacts[], dueDate: string | null): BulkPatch[] {
  return facts.filter((f) => f.dueDate !== dueDate).map((f) => ({ issue: f.id, dueDate }));
}

/** `I`: Assign to me; an issue already assigned to me stays unchanged. */
export function bulkAssignToMe(world: ComposerWorld, facts: readonly IssueFacts[]): BulkPatch[] {
  const mine = facts.filter((f) => f.assigneeId !== world.me);
  return bulkSingleChoice('assignee', mine, world.me);
}

/** The label of an estimate option, for a mixed estimate shown as "Mixed". */
export const estimateLabel = (config: EstimateConfig, value: number): string =>
  estimateValues(config).includes(value) ? formatEstimate(config, value) : String(value);
