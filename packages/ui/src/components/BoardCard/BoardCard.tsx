import { priorityLabel, type Priority, type StatusCategory } from '@surface/domain';
import type { CSSProperties, MouseEvent } from 'react';
import {
  cardHeight,
  CARD_MAX_LABELS,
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
  createdLabel?: string;
  updatedLabel?: string;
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

/** The chips a card with these props draws, in order: the input of `cardHeight` (SPEC-020 §3.8). */
export function boardCardChips(
  props: Pick<
    BoardCardProps,
    'status' | 'priority' | 'labels' | 'estimate' | 'dueDate' | 'createdLabel' | 'updatedLabel'
  >,
): ChipSpec[] {
  const chips: ChipSpec[] = [];
  if (props.status) chips.push({ kind: 'status' });
  if (props.priority !== undefined && props.priority !== 0) chips.push({ kind: 'priority' });
  for (const label of props.labels ?? []) chips.push({ kind: 'label', name: label.name });
  if (props.estimate) chips.push({ kind: 'estimate' });
  if (props.dueDate) chips.push({ kind: 'due' });
  if (props.createdLabel !== undefined) chips.push({ kind: 'created' });
  if (props.updatedLabel !== undefined) chips.push({ kind: 'updated' });
  return chips;
}

/**
 * A board card (SPEC-020 §3.5, §4.5), rendered at exactly `cardHeight`. It has no interactive
 * children: pills are pointer targets only, and opening and editing run from the card itself.
 */
export function BoardCard(props: BoardCardProps) {
  const {
    identifier,
    title,
    status,
    priority,
    labels = [],
    estimate,
    dueDate,
    createdLabel,
    updatedLabel,
    showIdentifier = true,
    assignee,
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

  const chips = boardCardChips(props);
  const height = cardHeight({ title, chips });
  const rows = chipRowCount(chips);
  const shownLabels = labels.slice(0, CARD_MAX_LABELS);
  const hiddenLabels = labels.length - shownLabels.length;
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
      <div className={cx(styles.identifier, !showIdentifier && styles.identifierHidden)}>
        {identifier}
      </div>
      <div className={styles.titleBlock}>
        <span className={styles.title}>{title}</span>
        <span className={styles.avatarSlot}>
          {assignee && <Avatar name={assignee.name} src={assignee.avatarUrl} size={20} />}
        </span>
      </div>
      {rows > 0 && (
        <div className={styles.chips}>
          {status && (
            <PropertyPill
              readOnly
              className={styles.chip}
              property="Status"
              value={status.name}
              icon={<StatusIcon category={status.category} color={status.color} />}
            />
          )}
          {priority !== undefined && priority !== 0 && (
            <PropertyPill
              readOnly
              className={styles.chip}
              property="Priority"
              value={priorityLabel(priority)}
              iconOnly
              icon={<PriorityIcon priority={priority} />}
            />
          )}
          {shownLabels.map((label) => (
            <LabelChip
              key={label.id}
              className={styles.chip}
              name={label.name}
              color={label.color}
            />
          ))}
          {hiddenLabels > 0 && <span className={styles.overflow}>{`+${hiddenLabels}`}</span>}
          {estimate && (
            <PropertyPill
              readOnly
              className={styles.chip}
              property="Estimate"
              value={estimate.label}
            />
          )}
          {dueDate && (
            <PropertyPill
              readOnly
              className={cx(styles.chip, dueDate.overdue && styles.overdue)}
              property="Due date"
              value={dueDate.label}
            />
          )}
          {createdLabel !== undefined && (
            <PropertyPill
              readOnly
              className={styles.chip}
              property="Created"
              value={createdLabel}
            />
          )}
          {updatedLabel !== undefined && (
            <PropertyPill
              readOnly
              className={styles.chip}
              property="Updated"
              value={updatedLabel}
            />
          )}
        </div>
      )}
    </div>
  );
}
