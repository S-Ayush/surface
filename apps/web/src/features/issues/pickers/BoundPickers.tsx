// The six bound pickers (SPEC-012 §3.5; PLAN-012 S6): each reads the replica for its issue and sends
// one `issue.update` with a partial input. The options come from `issue-pickers.ts`, the same
// ones the command menu offers. A host (the popover in `IssuePickersHost`) closes them with
// `onClose`; the labels picker applies its toggles when it closes, in any way.
import { parseDueDate, PRIORITIES } from '@surface/domain';
import {
  Avatar,
  DatePicker,
  PriorityIcon,
  PropertyPicker,
  StatusIcon,
  type PropertyPickerOption,
} from '@surface/ui';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useApp, useObserved } from '../../../app/context.js';
import type { ComposerWorld } from '../composer-model.js';
import { readComposerWorld } from '../composer-world.js';
import { readPlanningChoices } from '../planning-choices.js';
import {
  dueDateInput,
  labelsInput,
  pickerSpec,
  readIssueFacts,
  singleInput,
  type IssueFacts,
  type PickerSpec,
} from '../issue-pickers.js';
import { localToday } from '../useIssueRows.js';
import { sendIssueUpdate } from './send.js';
import { NONE } from '../picker-options.js';
import { ProjectSteps } from '../ProjectSteps.js';
import { milestoneOptions } from '../../planning/planning-data.js';

export interface BoundPickerProps {
  readonly issueId: string;
  /** The host closes its popover. Called after a pick or an apply, and on `Esc`. */
  readonly onClose: () => void;
  /** Set by the command-menu frame: `Backspace` on an empty search goes back a page (§3.5). */
  readonly onBack?: () => void;
  /** The search text changed (the menu frame's number-key hint). */
  readonly onQueryChange?: (query: string) => void;
}

/** The options with the icon each kind shows (status icon, priority bars, avatar). */
export function withPickerIcons(
  spec: PickerSpec,
  world: ComposerWorld,
): readonly PropertyPickerOption[] {
  if (spec.mode === 'date') return [];
  const icon = (id: string): ReactNode => {
    if (spec.kind === 'status') {
      const status = world.statuses.find((s) => s.id === id);
      return status && <StatusIcon category={status.category} color={status.color} />;
    }
    if (spec.kind === 'priority') {
      const priority = PRIORITIES.find((p) => String(p.value) === id);
      return priority && <PriorityIcon priority={priority.value} />;
    }
    if (spec.kind === 'assignee') {
      const user = world.users.find((u) => u.id === id);
      return user && <Avatar name={user.name} size={16} />;
    }
    return undefined;
  };
  return spec.options.map((option) => ({ ...option, icon: icon(option.id) }));
}

/** The issue, its team's world and the picker for `kind`, kept current as deltas arrive. */
function useBoundSpec(kind: PickerSpec['kind'], issueId: string) {
  const app = useApp();
  const read = useCallback(() => {
    const store = app.readyStore;
    const me = app.session?.userId;
    if (store === null || me === undefined) return undefined;
    const facts = readIssueFacts(store.pool, issueId);
    if (facts === undefined) return undefined;
    const world = readComposerWorld(store.pool, me, null, []);
    const planning =
      kind === 'project' || kind === 'cycle' ? readPlanningChoices(store.pool) : undefined;
    const spec = pickerSpec(kind, world, facts, planning);
    return spec === undefined ? undefined : { world, spec };
  }, [app, kind, issueId]);
  const current = useObserved(read);
  /** The issue as it is now (a pick is applied to what the replica holds, not to what was shown). */
  const factsNow = (): IssueFacts | undefined => {
    const store = app.readyStore;
    return store === null ? undefined : readIssueFacts(store.pool, issueId);
  };
  const send = (build: (facts: IssueFacts) => ReturnType<typeof singleInput>) => {
    const store = app.readyStore;
    const facts = factsNow();
    if (store === null || facts === undefined) return;
    void sendIssueUpdate(store, build(facts));
  };
  return { current, send };
}

/** SPEC-012 E3: an open picker for an issue that left the replica closes instead of going empty. */
function useCloseWhenGone(gone: boolean, onClose: () => void): void {
  useEffect(() => {
    if (gone) onClose();
  }, [gone, onClose]);
}

function SingleBound({
  kind,
  issueId,
  onClose,
  onBack,
  onQueryChange,
}: BoundPickerProps & {
  readonly kind: 'status' | 'priority' | 'assignee' | 'estimate' | 'project' | 'cycle';
}) {
  const { current, send } = useBoundSpec(kind, issueId);
  useCloseWhenGone(current === undefined, onClose);
  if (current === undefined || current.spec.mode !== 'single') return null;
  const { world, spec } = current;
  return (
    <PropertyPicker
      mode="single"
      label={spec.label}
      value={spec.value}
      options={withPickerIcons(spec, world)}
      onSelect={(id) => {
        send((facts) => singleInput(kind, facts, id));
      }}
      onClose={onClose}
      {...(onBack === undefined ? {} : { onBack })}
      {...(onQueryChange === undefined ? {} : { onQueryChange })}
    />
  );
}

export const StatusPicker = (props: BoundPickerProps) => <SingleBound kind="status" {...props} />;
export const PriorityPicker = (props: BoundPickerProps) => (
  <SingleBound kind="priority" {...props} />
);
export const AssigneePicker = (props: BoundPickerProps) => (
  <SingleBound kind="assignee" {...props} />
);
export const EstimatePicker = (props: BoundPickerProps) => (
  <SingleBound kind="estimate" {...props} />
);
export function ProjectPicker({ issueId, onClose, onBack, onQueryChange }: BoundPickerProps) {
  const { current, send } = useBoundSpec('project', issueId);
  const app = useApp();
  useCloseWhenGone(current === undefined, onClose);
  if (current === undefined || current.spec.mode !== 'single') return null;
  const { spec } = current;
  return (
    <ProjectSteps
      projects={spec.options.filter((option) => option.id !== NONE)}
      value={spec.value === NONE ? null : spec.value}
      milestonesOf={(id) => {
        const pool = app.readyStore?.pool;
        return pool === undefined ? [] : milestoneOptions(pool, id);
      }}
      onProject={(id) => {
        send((facts) => singleInput('project', facts, id ?? NONE));
      }}
      onMilestone={(milestone) => {
        if (milestone !== null) send((facts) => ({ issue: facts.id, milestone }));
      }}
      onClose={onClose}
      {...(onBack === undefined ? {} : { onBack })}
      {...(onQueryChange === undefined ? {} : { onQueryChange })}
    />
  );
}
export const CyclePicker = (props: BoundPickerProps) => <SingleBound kind="cycle" {...props} />;

export function LabelsPicker({ issueId, onClose, onBack, onQueryChange }: BoundPickerProps) {
  const { current, send } = useBoundSpec('labels', issueId);
  useCloseWhenGone(current === undefined, onClose);
  // What the picker opened with, kept: the toggles are measured against it, not against the issue
  // as it is when the picker closes (a concurrent change by someone else must survive).
  const [opened] = useState(() => (current?.spec.mode === 'multi' ? [...current.spec.values] : []));
  if (current === undefined || current.spec.mode !== 'multi') return null;
  const { spec } = current;
  return (
    <PropertyPicker
      mode="multi"
      label={spec.label}
      values={spec.values}
      options={spec.options}
      onApply={(ids) => {
        send((facts) => labelsInput(facts, opened, ids));
      }}
      onClose={onClose}
      {...(onBack === undefined ? {} : { onBack })}
      {...(onQueryChange === undefined ? {} : { onQueryChange })}
    />
  );
}

/** The list pickers by kind (the due date is a calendar and stays anchored, SPEC-012 D28). */
export const LIST_PICKERS = {
  status: StatusPicker,
  priority: PriorityPicker,
  assignee: AssigneePicker,
  labels: LabelsPicker,
  estimate: EstimatePicker,
  project: ProjectPicker,
  cycle: CyclePicker,
} as const;

export function DueDatePicker({ issueId, onClose }: BoundPickerProps) {
  const { current, send } = useBoundSpec('dueDate', issueId);
  const app = useApp();
  const store = app.readyStore;
  const facts = store === null ? undefined : readIssueFacts(store.pool, issueId);
  useCloseWhenGone(current === undefined || facts === undefined, onClose);
  if (current === undefined || facts === undefined) return null;
  const today = localToday();
  return (
    <DatePicker
      value={facts.dueDate}
      today={today}
      parse={(text) => parseDueDate(text, today)}
      onChange={(date) => {
        send((now) => dueDateInput(now, date));
      }}
      onClose={onClose}
    />
  );
}
