// The issue page's sidebar (SPEC-012 §3.4 item 5): Properties, Labels, Project and the relation
// sections, as Linear groups them; one PropertyPill per property, then
// "Created by" and "Updated". The pills open the bound pickers (PLAN-012 S6) unless the issue is
// read-only (archived, deleted, or not in the replica).
import { formatDueDate, formatEstimate, priorityLabel } from '@surface/domain';
import { Box, CalendarDays, Diamond, Gauge, Plus, RefreshCw, UserRound } from 'lucide-react';
import type { MouseEvent, ReactNode } from 'react';
import {
  Avatar,
  LabelChip,
  PriorityIcon,
  PropertyPicker,
  PropertyPill,
  StatusIcon,
  VisuallyHidden,
} from '@surface/ui';
import type { PickerKind } from './issue-pickers.js';
import { agoText, estimateRow, shortDate, type IssueView } from './issue-view.js';
import { ProfileLink } from '../directory/ProfileLink.js';
import { NONE } from './picker-options.js';
import { PickerPill } from './PickerPill.js';
import type { PlanningFacts } from '../planning/issue-side.js';
import styles from './issue-page.module.css';

function todayYmd(now: Date): string {
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

export function PropertiesPanel({
  view,
  now,
  onPick,
  stacked = false,
  creatorHandle,
  planning,
  onMilestone,
  children,
}: {
  /** Cycle, project and milestone as the replica holds them; absent for a read-only view. */
  planning?: PlanningFacts | null | undefined;
  /** Sets the milestone. Absent: read-only. */
  onMilestone?: (id: string | null) => void;
  /** The relation sections. */
  children?: ReactNode;
  /** The creator's handle, when the replica holds them: the name then opens their profile. */
  creatorHandle?: string | undefined;
  view: IssueView;
  now: Date;
  /** Opens the picker for a property, anchored to its pill. Absent: the pills are read-only. */
  onPick?: (kind: PickerKind, anchor: HTMLElement) => void;
  /** Below 768 px (SPEC-012 §7.3): the properties wrap as a row of pills under the title. */
  stacked?: boolean;
}) {
  /** The pill's props: a button that opens its picker, or read-only text. */
  const pill = (kind: PickerKind) =>
    onPick === undefined
      ? { readOnly: true as const }
      : {
          'data-property': kind,
          onClick: (event: MouseEvent<HTMLButtonElement>) => {
            onPick(kind, event.currentTarget);
          },
        };
  const estimate = estimateRow(view);
  const estimateText =
    estimate.shown && estimate.value !== null
      ? view.estimateConfig === null
        ? String(estimate.value)
        : formatEstimate(view.estimateConfig, estimate.value)
      : null;
  return (
    <section
      className={stacked ? `${styles.panel} ${styles.stacked}` : styles.panel}
      aria-label="Properties"
    >
      <p className={styles.sectionLabel} aria-hidden="true">
        Properties
      </p>
      <dl className={styles.properties}>
        <div className={styles.property}>
          <VisuallyHidden asChild>
            <dt>Status</dt>
          </VisuallyHidden>
          <dd>
            <PropertyPill
              variant="panel"
              {...pill('status')}
              property="Status"
              value={view.status.name}
              icon={<StatusIcon category={view.status.category} color={view.status.color} />}
            />
          </dd>
        </div>
        <div className={styles.property}>
          <VisuallyHidden asChild>
            <dt>Priority</dt>
          </VisuallyHidden>
          <dd>
            <PropertyPill
              variant="panel"
              {...pill('priority')}
              property="Priority"
              value={priorityLabel(view.priority)}
              icon={<PriorityIcon priority={view.priority} />}
            />
          </dd>
        </div>
        <div className={styles.property}>
          <VisuallyHidden asChild>
            <dt>Assignee</dt>
          </VisuallyHidden>
          <dd>
            <PropertyPill
              variant="panel"
              {...pill('assignee')}
              property="Assignee"
              value={view.assignee?.name ?? null}
              icon={
                view.assignee === null ? (
                  <UserRound size={16} aria-hidden="true" />
                ) : (
                  <Avatar name={view.assignee.name} size={16} />
                )
              }
            />
          </dd>
        </div>
        {estimate.shown && (
          <div className={styles.property}>
            <VisuallyHidden asChild>
              <dt>Estimate</dt>
            </VisuallyHidden>
            <dd>
              <PropertyPill
                variant="panel"
                {...pill('estimate')}
                property="Estimate"
                value={estimateText}
                icon={<Gauge size={16} aria-hidden="true" />}
              />
              {estimate.offScale && <span className={styles.hint}>Off scale</span>}
            </dd>
          </div>
        )}
        <div className={styles.property}>
          <VisuallyHidden asChild>
            <dt>Due date</dt>
          </VisuallyHidden>
          <dd>
            <PropertyPill
              variant="panel"
              {...pill('dueDate')}
              property="Due date"
              icon={<CalendarDays size={16} aria-hidden="true" />}
              value={view.dueDate === null ? null : formatDueDate(view.dueDate, todayYmd(now))}
            />
          </dd>
        </div>
        {planning?.cycleShown === true && (
          <div className={styles.property}>
            <VisuallyHidden asChild>
              <dt>Cycle</dt>
            </VisuallyHidden>
            <dd>
              <PropertyPill
                variant="panel"
                {...pill('cycle')}
                property="Cycle"
                placeholder="Add to cycle"
                value={planning.cycleName}
                icon={<RefreshCw size={16} aria-hidden="true" />}
              />
            </dd>
          </div>
        )}
      </dl>
      <div className={styles.group}>
        <p className={styles.sectionLabel} aria-hidden="true">
          Labels
        </p>
        <Labels view={view} pill={onPick === undefined ? undefined : pill('labels')} />
      </div>
      {planning !== undefined && planning !== null && (
        <div className={styles.group}>
          <p className={styles.sectionLabel} aria-hidden="true">
            Project
          </p>
          <PropertyPill
            variant="panel"
            {...pill('project')}
            property="Project"
            placeholder="Add to project"
            value={planning.projectName}
            icon={<Box size={16} aria-hidden="true" />}
          />
          {(planning.milestones.length > 0 || planning.milestoneId !== null) &&
            (onMilestone === undefined ? (
              <PropertyPill
                variant="panel"
                readOnly
                property="Milestone"
                value={planning.milestoneName}
                icon={<Diamond size={16} aria-hidden="true" />}
              />
            ) : (
              <PickerPill
                variant="panel"
                property="Milestone"
                label="Set milestone"
                value={planning.milestoneName}
                icon={<Diamond size={16} aria-hidden="true" />}
                picker={(close) => (
                  <PropertyPicker
                    mode="single"
                    label="Set milestone"
                    value={planning.milestoneId ?? NONE}
                    options={[{ id: NONE, label: 'No milestone' }, ...planning.milestones]}
                    onSelect={(id) => {
                      onMilestone(id === NONE ? null : id);
                    }}
                    onClose={close}
                  />
                )}
              />
            ))}
        </div>
      )}
      {children}
      <div>
        <p className={styles.meta}>
          Created
          {view.creatorName === null ? null : (
            <>
              {' by '}
              {creatorHandle === undefined ? (
                view.creatorName
              ) : (
                <ProfileLink displayName={creatorHandle}>{view.creatorName}</ProfileLink>
              )}
            </>
          )}
          {` · ${shortDate(new Date(view.createdAt), now)}`}
        </p>
        <p className={styles.meta}>{`Updated ${agoText(view.updatedAt, now)}`}</p>
      </div>
    </section>
  );
}

/** Chips and "+" (the whole row opens the labels picker). */
function Labels({
  view,
  pill,
}: {
  view: IssueView;
  pill:
    { 'data-property'?: string; onClick?: (e: MouseEvent<HTMLButtonElement>) => void } | undefined;
}) {
  const names = view.labels.map((label) => label.name).join(', ');
  const chips = view.labels.map((label) => (
    <LabelChip key={label.id} name={label.name} color={label.color} />
  ));
  if (pill === undefined) {
    return (
      <div className={styles.labelRow}>
        <VisuallyHidden>{`Labels: ${names || 'none'}`}</VisuallyHidden>
        <span className={styles.labelChips} aria-hidden="true">
          {chips}
        </span>
      </div>
    );
  }
  return (
    <button type="button" className={styles.labelRow} {...pill}>
      <VisuallyHidden>{`Labels: ${names || 'none'}, change`}</VisuallyHidden>
      <span className={styles.labelChips} aria-hidden="true">
        {chips}
        <span className={styles.labelAdd}>
          <Plus />
          {view.labels.length === 0 && 'Add label'}
        </span>
      </span>
    </button>
  );
}
