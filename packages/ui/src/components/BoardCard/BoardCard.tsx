import { priorityLabel, type Priority, type StatusCategory } from '@surface/domain';
import { Ban } from 'lucide-react';
import { Fragment, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import {
  cardHeight,
  CARD_MAX_LABELS,
  chipRowBreak,
  chipRowCount,
  titleLineCount,
  type ChipSpec,
} from '../../board-card-height.js';
import { cx } from '../../internal/cx.js';
import type { LabelHue } from '../../tokens.gen.js';
import { Avatar } from '../Avatar/Avatar.js';
import { LabelChip } from '../LabelChip/LabelChip.js';
import { PriorityIcon } from '../PriorityIcon/PriorityIcon.js';
import { PropertyPill } from '../PropertyPill/PropertyPill.js';
import { StatusIcon } from '../StatusIcon/StatusIcon.js';
import styles from './BoardCard.module.css';

export type BoardCardProps = {
  /** "ENG-42", or "ENG-…" for a pending issue. */
  identifier: string;
  title: string;
  /** Display properties (SPEC-020 §3.8): a property the view hides is `undefined`. */
  status?: { name: string; category: StatusCategory; color: LabelHue };
  /** `0` (no priority) has no chip. */
  priority?: Priority;
  labels?: readonly { id: string; name: string; color: LabelHue }[];
  /** No value (`null`) has no chip. */
  estimate?: { label: string; offScale?: boolean } | null;
  dueDate?: { label: string; overdue?: boolean } | null;
  /** The names of the issue's project, cycle and milestone; no value has no chip. */
  project?: string | null;
  cycle?: string | null;
  milestone?: string | null;
  createdLabel?: string;
  updatedLabel?: string;
  /** Set when an open issue blocks this one: the icon's tooltip and accessible name (SPEC-030 §4.2). */
  blocked?: string;
  /** The identifier line stays reserved when hidden, so the height bounds don't move. */
  showIdentifier?: boolean;
  /** Shown at the right end; its width is reserved either way. */
  assignee?: { name: string; avatarUrl?: string } | null;
  pending?: boolean;
  focused?: boolean;
  /** Draw the keyboard-focus treatment for a focused card (as IssueRow). Default true. */
  showFocus?: boolean;
  selected?: boolean;
  tabIndex?: 0 | -1;
  /** BoardColumn sets `option` and the set position (SPEC-020 §3.5). */
  role?: 'option';
  'aria-setsize'?: number;
  'aria-posinset'?: number;
  style?: CSSProperties;
  className?: string;
  onOpen?: () => void;
  onContextMenu?: (event: MouseEvent<HTMLDivElement>) => void;
};

type ChipItem = {
  readonly spec: ChipSpec;
  /** What the card draws for this chip; `null` for a label past the third (it is in "+n"). */
  readonly node: ReactNode;
};

/**
 * The card's chips in one list, in SPEC-020 §3.8's order: priority, status, labels, estimate, due
 * date, project, cycle, milestone, created, updated. The card draws this list and `cardHeight` counts its `spec`s, so the
 * two cannot differ (SPEC-020 §4.5).
 */
function chipItems(
  props: Pick<
    BoardCardProps,
    | 'status'
    | 'priority'
    | 'labels'
    | 'estimate'
    | 'dueDate'
    | 'project'
    | 'cycle'
    | 'milestone'
    | 'createdLabel'
    | 'updatedLabel'
  >,
): ChipItem[] {
  const {
    status,
    priority,
    labels = [],
    estimate,
    dueDate,
    project,
    cycle,
    milestone,
    createdLabel,
    updatedLabel,
  } = props;
  const items: ChipItem[] = [];
  if (priority !== undefined && priority !== 0) {
    items.push({
      spec: { kind: 'priority' },
      node: (
        <PropertyPill
          key="priority"
          readOnly
          className={cx(styles.chip, styles.bare)}
          property="Priority"
          value={priorityLabel(priority)}
          iconOnly
          icon={<PriorityIcon priority={priority} />}
        />
      ),
    });
  }
  if (status) {
    items.push({
      spec: { kind: 'status', text: status.name },
      node: (
        <PropertyPill
          key="status"
          readOnly
          className={cx(styles.chip, styles.bare)}
          property="Status"
          value={status.name}
          icon={<StatusIcon category={status.category} color={status.color} />}
        />
      ),
    });
  }
  labels.forEach((label, index) => {
    let node: ReactNode = null;
    if (index < CARD_MAX_LABELS) {
      node = (
        <LabelChip key={label.id} className={styles.chip} name={label.name} color={label.color} />
      );
    } else if (index === CARD_MAX_LABELS) {
      node = (
        <span key="more" className={styles.overflow}>
          {`+${labels.length - CARD_MAX_LABELS}`}
        </span>
      );
    }
    items.push({ spec: { kind: 'label', name: label.name }, node });
  });
  if (estimate) {
    items.push({
      spec: { kind: 'estimate', text: estimate.label },
      node: (
        <PropertyPill
          key="estimate"
          readOnly
          className={cx(styles.chip, styles.bare, estimate.offScale && styles.offScale)}
          property="Estimate"
          value={estimate.label}
        />
      ),
    });
  }
  if (dueDate) {
    items.push({
      spec: { kind: 'due', text: dueDate.label },
      node: (
        <PropertyPill
          key="due"
          readOnly
          className={cx(styles.chip, styles.bare, dueDate.overdue && styles.overdue)}
          property="Due date"
          // The visible text stays the date; the accessible value adds "overdue".
          value={dueDate.overdue ? `${dueDate.label}, overdue` : dueDate.label}
          valueContent={dueDate.label}
        />
      ),
    });
  }
  const named = [
    ['project', 'Project', project],
    ['cycle', 'Cycle', cycle],
    ['milestone', 'Milestone', milestone],
  ] as const;
  for (const [kind, property, name] of named) {
    if (name === undefined || name === null) continue;
    items.push({
      spec: { kind, name },
      node: (
        <PropertyPill
          key={kind}
          readOnly
          className={cx(styles.chip, styles.bare)}
          property={property}
          value={name}
        />
      ),
    });
  }
  if (createdLabel !== undefined) {
    items.push({
      spec: { kind: 'created', text: createdLabel },
      node: (
        <PropertyPill
          key="created"
          readOnly
          className={cx(styles.chip, styles.bare)}
          property="Created"
          value={createdLabel}
        />
      ),
    });
  }
  if (updatedLabel !== undefined) {
    items.push({
      spec: { kind: 'updated', text: updatedLabel },
      node: (
        <PropertyPill
          key="updated"
          readOnly
          className={cx(styles.chip, styles.bare)}
          property="Updated"
          value={updatedLabel}
        />
      ),
    });
  }
  return items;
}

/** The chips a card with these props draws, in order: the input of `cardHeight` (SPEC-020 §3.8). */
export function boardCardChips(props: Parameters<typeof chipItems>[0]): ChipSpec[] {
  return chipItems(props).map((item) => item.spec);
}

/**
 * A board card (SPEC-020 §3.5, §4.5), rendered at exactly `cardHeight`. It has no interactive
 * children: pills are pointer targets only, and opening and editing run from the card itself.
 */
export function BoardCard(props: BoardCardProps) {
  const {
    identifier,
    title,
    showIdentifier = true,
    assignee,
    blocked,
    pending = false,
    focused = false,
    showFocus = true,
    selected,
    tabIndex = -1,
    role,
    style,
    className,
    onOpen,
    onContextMenu,
  } = props;

  const items = chipItems(props);
  const chips = items.map((item) => item.spec);
  const height = cardHeight({ title, chips });
  const rows = chipRowCount(chips);
  const breakAt = chipRowBreak(chips);
  const cardStyle: CSSProperties & Record<`--${string}`, number> = {
    ...style,
    height,
    '--title-lines': titleLineCount(title),
    '--chip-rows': rows,
  };

  return (
    <div
      role={role}
      aria-setsize={props['aria-setsize']}
      aria-posinset={props['aria-posinset']}
      aria-selected={role === 'option' ? (selected ?? false) : undefined}
      tabIndex={tabIndex}
      data-focused={focused || undefined}
      data-focus-visible={(focused && showFocus) || undefined}
      data-selected={selected === true ? true : undefined}
      data-pending={pending || undefined}
      className={cx(styles.root, className)}
      style={cardStyle}
      onClick={onOpen}
      onContextMenu={onContextMenu}
    >
      <div className={styles.identifier}>
        <span className={cx(!showIdentifier && styles.identifierHidden)}>{identifier}</span>
        {blocked !== undefined && (
          <span role="img" aria-label={blocked} title={blocked} className={styles.blocked}>
            <Ban size={12} aria-hidden="true" />
          </span>
        )}
      </div>
      <div className={styles.titleBlock}>
        <span className={styles.title}>{title}</span>
        <span className={styles.avatarSlot}>
          {assignee && <Avatar name={assignee.name} src={assignee.avatarUrl} size={20} />}
        </span>
      </div>
      {rows > 0 && (
        <div className={styles.chips}>
          {items.map((item, index) => (
            <Fragment key={index}>
              {index === breakAt && <span aria-hidden="true" className={styles.break} />}
              {item.node}
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
}
