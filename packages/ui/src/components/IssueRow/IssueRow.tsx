import type { Priority, StatusCategory } from '@surface/domain';
import { priorityLabel } from '@surface/domain';
import { Ban, Box, RefreshCw } from 'lucide-react';
import type { CSSProperties, MouseEvent } from 'react';
import { cx } from '../../internal/cx.js';
import { VisuallyHidden } from '../../visually-hidden.js';
import type { LabelHue } from '../../tokens.gen.js';
import { Avatar } from '../Avatar/Avatar.js';
import { LabelChip } from '../LabelChip/LabelChip.js';
import { PriorityIcon } from '../PriorityIcon/PriorityIcon.js';
import { PropertyPill } from '../PropertyPill/PropertyPill.js';
import { StatusIcon } from '../StatusIcon/StatusIcon.js';
import styles from './IssueRow.module.css';

export type IssueRowProperty =
  'priority' | 'status' | 'labels' | 'estimate' | 'dueDate' | 'project' | 'cycle' | 'assignee';

/**
 * The display properties that are list columns (SPEC-020 §3.8). Title is always shown and isn't
 * one of them.
 */
export type IssueRowColumn =
  | 'priority'
  | 'id'
  | 'status'
  | 'labels'
  | 'estimate'
  | 'dueDate'
  | 'project'
  | 'cycle'
  | 'milestone'
  | 'assignee'
  | 'createdAt'
  | 'updatedAt';

/** The M1 list's columns (SPEC-020 §3.8 defaults; `updatedAt` is off). */
export const DEFAULT_ISSUE_ROW_COLUMNS: readonly IssueRowColumn[] = [
  'priority',
  'id',
  'status',
  'labels',
  'estimate',
  'dueDate',
  'assignee',
  'createdAt',
];

export type IssueRowProps = {
  /** 1-based position in the grid: `aria-rowindex`. */
  rowIndex: number;
  /** "ENG-42", or "ENG-…" for a pending issue. */
  identifier: string;
  title: string;
  priority: Priority;
  status: { name: string; category: StatusCategory; color: LabelHue };
  labels?: readonly { id: string; name: string; color: LabelHue }[];
  /** Hidden when undefined (the team doesn't use estimates); an empty value is null. */
  estimate?: { label: string; offScale?: boolean } | null;
  dueDate?: { label: string; overdue?: boolean } | null;
  /** The names of the issue's project, cycle and milestone; none when it has none (SPEC-020 §3.8). */
  project?: string | null;
  cycle?: string | null;
  milestone?: string | null;
  /**
   * Set when an open issue blocks this one (SPEC-030 §4.2): the text of the icon's tooltip and
   * accessible name, "Blocked by ENG-4 Fix the loop". The icon shows whatever the columns are.
   */
  blocked?: string;
  /** Set on a parent: its visible sub-issues and how many are completed (SPEC-030 §5.3). */
  subIssues?: { done: number; total: number };
  assignee?: { name: string; avatarUrl?: string } | null;
  /** The short created date ("Nov 6"). Hidden when undefined. For deleted issues, the deletion day. */
  createdLabel?: string;
  /** The short updated date ("2h ago"). Hidden when undefined or when `updatedAt` isn't a visible column. */
  updatedLabel?: string;
  /** The full time of `updatedLabel`, shown as a tooltip (SPEC-020 §3.8). */
  updatedTitle?: string;
  /**
   * The visible columns (SPEC-020 §3.8). The order of the array is ignored: columns keep the
   * order of §3.8. Title is always shown. Absent, the M1 set (`DEFAULT_ISSUE_ROW_COLUMNS`).
   * Estimate also needs an `estimate` value (a team that uses estimates), created and updated need
   * their labels. Ignored when `compact`.
   */
  columns?: readonly IssueRowColumn[];
  /** Narrow row, below 768 px: priority, identifier, title, status and assignee, whatever `columns` says (SPEC-020 §7.3). */
  compact?: boolean;
  /**
   * Show the team key in the identifier ("ENG-42"). Default true, as in M1. False shows the
   * number alone ("42"), for a view that is one team's.
   */
  showTeamKey?: boolean;
  /** The row's key, group path and issue id (SPEC-020 §3.3): one issue can show in several groups. Rendered as `data-row-key`. */
  rowKey?: string;
  /** Pending: the server hasn't confirmed the issue yet. */
  pending?: boolean;
  /** The row has keyboard focus (set by the list's focus model; the DOM focus follows tabIndex). */
  focused?: boolean;
  /**
   * Draw the keyboard-focus treatment (D-f) for a focused row. The list turns it off until the
   * first key press, so nothing looks focused on first load. Default true.
   */
  showFocus?: boolean;
  /** The row is in the multi-select set (M2): `--bg-selected` and an accent ring. */
  selected?: boolean;
  /** Roving tabindex from VirtualList. */
  tabIndex?: 0 | -1;
  /** `aria-level` in a treegrid: group headers are 1, so rows default to 2. */
  level?: number;
  style?: CSSProperties;
  className?: string;
  /** Click on the row (not on a pill): open the issue. */
  onOpen?: () => void;
  /** Pills become buttons when this is set; absent, they are read-only text. */
  onPropertyClick?: (property: IssueRowProperty, anchor: HTMLElement) => void;
  /** Right-click or the context-menu key. */
  onContextMenu?: (event: MouseEvent<HTMLDivElement>) => void;
};

/**
 * One issue in a list (design-system §5.3, SPEC-012 §3.3 item 5): fixed columns priority,
 * identifier, status, title, labels, estimate, due date, assignee, created. It is a `row` of a
 * `grid`; the list owns focus (roving tabindex) and the keys.
 */
export function IssueRow(props: IssueRowProps) {
  const {
    rowIndex,
    identifier,
    title,
    priority,
    status,
    labels = [],
    estimate,
    dueDate,
    project,
    cycle,
    milestone,
    blocked,
    subIssues,
    assignee,
    createdLabel,
    updatedLabel,
    updatedTitle,
    columns,
    showTeamKey = true,
    rowKey,
    compact = false,
    pending = false,
    focused = false,
    showFocus = true,
    selected,
    tabIndex = -1,
    level = 2,
    style,
    className,
    onOpen,
    onPropertyClick,
    onContextMenu,
  } = props;

  const visible = new Set<IssueRowColumn>(columns ?? DEFAULT_ISSUE_ROW_COLUMNS);
  const has = (column: IssueRowColumn) => compact || visible.has(column);
  const shownIdentifier = showTeamKey
    ? identifier
    : identifier.slice(identifier.lastIndexOf('-') + 1);

  const pill = (property: IssueRowProperty) =>
    onPropertyClick
      ? {
          onClick: (event: MouseEvent<HTMLButtonElement>) => {
            event.stopPropagation();
            onPropertyClick(property, event.currentTarget);
          },
          tabIndex: -1,
        }
      : { readOnly: true as const };

  const statusPill = (
    <PropertyPill
      property="Status"
      value={status.name}
      iconOnly
      icon={<StatusIcon category={status.category} color={status.color} />}
      {...pill('status')}
    />
  );
  const assigneePill = (
    <PropertyPill
      property="Assignee"
      value={assignee?.name ?? null}
      iconOnly
      icon={
        assignee ? (
          <Avatar name={assignee.name} src={assignee.avatarUrl} size={20} aria-hidden="true" />
        ) : (
          <span className={styles.noAssignee} aria-hidden="true" />
        )
      }
      {...pill('assignee')}
    />
  );

  return (
    <div
      role="row"
      aria-rowindex={rowIndex}
      aria-level={level}
      tabIndex={tabIndex}
      data-focused={focused || undefined}
      data-focus-visible={(focused && showFocus) || undefined}
      data-selected={selected === true ? true : undefined}
      aria-selected={selected}
      data-row-key={rowKey}
      data-compact={compact || undefined}
      data-pending={pending || undefined}
      className={cx(styles.root, compact && styles.compact, className)}
      style={style}
      onClick={onOpen}
      onContextMenu={onContextMenu}
    >
      {has('priority') && (
        <div role="gridcell" className={cx(styles.cell, styles.priority)}>
          <PropertyPill
            property="Priority"
            value={priorityLabel(priority)}
            iconOnly
            icon={<PriorityIcon priority={priority} />}
            {...pill('priority')}
          />
        </div>
      )}
      {has('id') && (
        <div role="gridcell" className={cx(styles.cell, styles.identifier)}>
          {shownIdentifier}
        </div>
      )}
      {!compact && visible.has('status') && (
        <div role="gridcell" className={cx(styles.cell, styles.status)}>
          {statusPill}
        </div>
      )}
      <div role="gridcell" className={cx(styles.cell, styles.title)}>
        <span className={styles.titleText}>{title}</span>
        {blocked !== undefined && (
          <span role="img" aria-label={blocked} title={blocked} className={styles.blocked}>
            <Ban size={14} aria-hidden="true" />
          </span>
        )}
      </div>
      {compact ? (
        <div role="gridcell" className={cx(styles.cell, styles.status)}>
          {statusPill}
        </div>
      ) : (
        <>
          {subIssues !== undefined && (
            <div role="gridcell" className={cx(styles.cell, styles.subIssues)}>
              <span className={styles.subIssueChip}>
                <svg viewBox="0 0 16 16" aria-hidden="true" className={styles.ring}>
                  <circle cx="8" cy="8" r="6" className={styles.ringTrack} />
                  <circle
                    cx="8"
                    cy="8"
                    r="6"
                    className={styles.ringValue}
                    pathLength={100}
                    strokeDasharray={`${String((subIssues.done / subIssues.total) * 100)} 100`}
                    transform="rotate(-90 8 8)"
                  />
                </svg>
                <span aria-hidden="true">{`${String(subIssues.done)}/${String(subIssues.total)}`}</span>
                <VisuallyHidden>{`${String(subIssues.done)} of ${String(subIssues.total)} sub-issues done`}</VisuallyHidden>
              </span>
            </div>
          )}
          {visible.has('labels') && (
            <div role="gridcell" className={cx(styles.cell, styles.labels)}>
              {labels.length > 0 &&
                (onPropertyClick ? (
                  <button
                    type="button"
                    className={styles.labelsButton}
                    tabIndex={-1}
                    onClick={(event) => {
                      event.stopPropagation();
                      onPropertyClick('labels', event.currentTarget);
                    }}
                  >
                    <VisuallyHidden>{`Labels: ${labels.map((label) => label.name).join(', ')}, change`}</VisuallyHidden>
                    <span aria-hidden="true" className={styles.labelsInner}>
                      {labels.map((label) => (
                        <LabelChip key={label.id} name={label.name} color={label.color} />
                      ))}
                    </span>
                  </button>
                ) : (
                  <span className={styles.labelsInner}>
                    {labels.map((label) => (
                      <LabelChip key={label.id} name={label.name} color={label.color} />
                    ))}
                  </span>
                ))}
            </div>
          )}
          {visible.has('estimate') && estimate !== undefined && (
            <div role="gridcell" className={cx(styles.cell, styles.estimate)}>
              <PropertyPill
                property="Estimate"
                value={estimate?.label ?? null}
                className={estimate?.offScale ? styles.offScale : undefined}
                {...pill('estimate')}
              />
            </div>
          )}
          {visible.has('dueDate') && (
            <div role="gridcell" className={cx(styles.cell, styles.date)}>
              {dueDate && (
                <PropertyPill
                  property="Due date"
                  value={dueDate.label}
                  className={dueDate.overdue ? styles.overdue : undefined}
                  {...pill('dueDate')}
                />
              )}
            </div>
          )}
          {visible.has('project') && (
            <div role="gridcell" className={cx(styles.cell, styles.project)}>
              {project && (
                <PropertyPill
                  property="Project"
                  value={project}
                  icon={<Box aria-hidden="true" />}
                  {...pill('project')}
                />
              )}
            </div>
          )}
          {visible.has('cycle') && (
            <div role="gridcell" className={cx(styles.cell, styles.cycle)}>
              {cycle && (
                <PropertyPill
                  property="Cycle"
                  value={cycle}
                  icon={<RefreshCw aria-hidden="true" />}
                  {...pill('cycle')}
                />
              )}
            </div>
          )}
          {visible.has('milestone') && (
            <div role="gridcell" className={cx(styles.cell, styles.milestone)}>
              {/* No milestone picker yet, so this pill is text. */}
              {milestone && <PropertyPill property="Milestone" value={milestone} readOnly />}
            </div>
          )}
        </>
      )}
      {has('assignee') && (
        <div role="gridcell" className={cx(styles.cell, styles.assignee)}>
          {assigneePill}
        </div>
      )}
      {!compact && visible.has('createdAt') && createdLabel !== undefined && (
        <div role="gridcell" className={cx(styles.cell, styles.created)}>
          {createdLabel}
        </div>
      )}
      {!compact && visible.has('updatedAt') && updatedLabel !== undefined && (
        <div role="gridcell" className={cx(styles.cell, styles.created)} title={updatedTitle}>
          {updatedLabel}
        </div>
      )}
    </div>
  );
}
