// One label or group on the labels page (SPEC-010 §3.2): a color dot, the name, the description
// (editable in place), the usage columns (from `label.usage`, "—" until it answers and offline),
// the created day and a "…" menu.
// It is an option of the page's listbox in the `settings-row` scope: its keys are the registry's
// (rowKeys.ts), not handlers here. A group row also has the group type select and an expand toggle.
import { Menu } from '@surface/ui';
import {
  Archive,
  ArchiveRestore,
  ChevronRight,
  ListFilter,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
  Upload,
} from 'lucide-react';
import { useState, type KeyboardEvent } from 'react';
import { LABEL_ROW_ATTRIBUTE } from './rowKeys.js';
import { dayText, fullDayText, UNKNOWN_USAGE, type LabelItem, type UsageColumns } from './model.js';
import { useRowTarget } from '../context-menu/row-commands.js';
import styles from './labels.module.css';

const LABEL_COMMANDS: Readonly<Record<string, string>> = {
  'View labeled issues': 'label:view-issues',
  'Edit label name': 'label:rename',
  'Move to workspace…': 'label:move-to-workspace',
  'Archive…': 'label:archive',
  Unarchive: 'label:archive',
  'Delete…': 'label:delete',
};

export type LabelRowProps = {
  readonly label: LabelItem;
  /** 0 for a top-level label or group, 1 for a label inside a group. */
  readonly depth: 0 | 1;
  readonly expanded?: boolean;
  readonly canEdit: boolean;
  /** "Move to workspace…" is offered (a team label or group that sits in no group). */
  readonly canMove: boolean;
  /** The label's group is archived: it can't be unarchived alone (E14). */
  readonly groupArchived?: boolean;
  /** The row the listbox's roving tab stop is on. */
  readonly active: boolean;
  /** Used in, Issues and Last applied (`label.usage`); "—" each until it answers. */
  readonly usage?: UsageColumns;
  readonly onFocus: () => void;
  readonly onToggle?: () => void;
  readonly onEdit: () => void;
  readonly onAddToGroup?: () => void;
  readonly onMove: () => void;
  /** "View labeled issues"; left out where the label has no page yet. */
  readonly onViewIssues?: (() => void) | undefined;
  readonly onArchive: () => void;
  readonly onUnarchive: () => void;
  readonly onDelete: () => void;
  readonly onDescription: (description: string) => void;
  readonly onExclusive: (exclusive: boolean) => void;
};

export function LabelRow({
  label,
  depth,
  expanded,
  canEdit,
  canMove,
  groupArchived = false,
  active,
  usage = UNKNOWN_USAGE,
  onFocus,
  onToggle,
  onEdit,
  onAddToGroup,
  onMove,
  onViewIssues,
  onArchive,
  onUnarchive,
  onDelete,
  onDescription,
  onExclusive,
}: LabelRowProps) {
  const [draft, setDraft] = useState<string>();
  const saved = label.description ?? '';
  const commit = () => {
    if (draft !== undefined && draft.trim() !== saved) onDescription(draft.trim());
    setDraft(undefined);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') event.currentTarget.blur();
    if (event.key === 'Escape') {
      setDraft(undefined);
      event.currentTarget.blur();
    }
  };
  const items = [
    ...(onViewIssues === undefined
      ? []
      : [
          {
            type: 'item' as const,
            label: 'View labeled issues',
            icon: <ListFilter size={16} />,
            onSelect: onViewIssues,
          },
        ]),
    {
      type: 'item' as const,
      label: 'Edit label name',
      icon: <Pencil size={16} />,
      onSelect: onEdit,
    },
    // Not offered on an archived group: nobody can create a label in it (E14).
    ...(label.isGroup && !label.archived && onAddToGroup !== undefined
      ? [
          {
            type: 'item' as const,
            label: 'Add label to group',
            icon: <Plus size={16} />,
            onSelect: onAddToGroup,
          },
        ]
      : []),
    ...(canMove
      ? [
          {
            type: 'item' as const,
            label: 'Move to workspace…',
            icon: <Upload size={16} />,
            onSelect: onMove,
          },
        ]
      : []),
    // An archived label of an archived group stays until the group is unarchived (E14).
    ...(label.archived
      ? groupArchived
        ? []
        : [
            {
              type: 'item' as const,
              label: 'Unarchive',
              icon: <ArchiveRestore size={16} />,
              onSelect: onUnarchive,
            },
          ]
      : [
          {
            type: 'item' as const,
            label: 'Archive…',
            icon: <Archive size={16} />,
            onSelect: onArchive,
          },
        ]),
    { type: 'item' as const, label: 'Delete…', icon: <Trash2 size={16} />, onSelect: onDelete },
  ];
  // The row's commands (SPEC-022 §3.11), the `⋯` button's items under stable ids.
  const contextMenu = useRowTarget(
    'label',
    label.name,
    // Someone who can't edit still gets the reading command (SPEC-022 §3.11).
    items
      .filter((item) => canEdit || item.label === 'View labeled issues')
      .map((item) => ({
        id: LABEL_COMMANDS[item.label] ?? 'label:add-to-group',
        title: item.label === 'Edit label name' ? 'Edit label name…' : item.label,
        destructive: item.label === 'Delete…',
        run: item.onSelect,
      })),
    label.id,
  );
  return (
    <div
      role="option"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      data-shortcut-scope="settings-row"
      {...{ [LABEL_ROW_ATTRIBUTE]: label.id }}
      data-depth={depth}
      className={styles.row}
      {...contextMenu}
      onFocus={onFocus}
    >
      {label.isGroup ? (
        <button
          type="button"
          className={styles.toggle}
          aria-label={`${expanded === true ? 'Collapse' : 'Expand'} ${label.name}`}
          aria-expanded={expanded === true}
          // The row's keys cover this; Tab goes row to row.
          tabIndex={-1}
          onClick={onToggle}
        >
          <ChevronRight size={16} aria-hidden="true" data-open={expanded === true || undefined} />
        </button>
      ) : (
        <span className={styles.toggle} aria-hidden="true" />
      )}
      <span
        className={styles.dot}
        aria-hidden="true"
        style={{ backgroundColor: `var(--label-${label.color})` }}
      />
      <span className={styles.name}>
        {label.groupName === undefined ? label.name : `${label.groupName}/${label.name}`}
      </span>
      {label.isGroup && canEdit ? (
        <Menu
          align="end"
          trigger={
            <button
              type="button"
              className={styles.groupType}
              aria-label={`Group type of ${label.name}`}
              tabIndex={-1}
            >
              Group type: {label.exclusive ? 'Single' : 'Multiple'}
            </button>
          }
          items={[
            {
              type: 'radio',
              label: 'Group type',
              value: label.exclusive ? 'single' : 'multiple',
              options: [
                { value: 'single', label: 'Single' },
                { value: 'multiple', label: 'Multiple' },
              ],
              onValueChange: (value) => onExclusive(value === 'single'),
            },
          ]}
        />
      ) : label.isGroup ? (
        <span className={styles.meta}>{label.exclusive ? 'Single' : 'Multiple'}</span>
      ) : null}
      {canEdit ? (
        <input
          className={styles.description}
          data-column="description"
          aria-label={`Description of ${label.name}`}
          placeholder="Add description…"
          value={draft ?? saved}
          tabIndex={-1}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={onKeyDown}
        />
      ) : (
        <span
          className={styles.descriptionText}
          data-column="description"
          title={saved || undefined}
        >
          {saved}
        </span>
      )}
      <span className={styles.column} data-column="used-in">
        {usage.usedIn}
      </span>
      <span className={styles.column} data-column="issues">
        {usage.issues}
      </span>
      <span className={styles.column} data-column="last-applied" title={usage.lastAppliedFull}>
        {usage.lastApplied}
      </span>
      <span className={styles.column} data-column="created" title={fullDayText(label.createdAt)}>
        {dayText(label.createdAt)}
      </span>
      {canEdit ? (
        <Menu
          align="end"
          trigger={
            <button
              type="button"
              className={styles.menuButton}
              aria-label={`Actions for ${label.name}`}
              // The row's keys cover these; Tab goes row to row (settings-row keys).
              tabIndex={-1}
            >
              <MoreHorizontal size={16} aria-hidden="true" />
            </button>
          }
          items={items}
        />
      ) : (
        <span className={styles.menuSpace} />
      )}
    </div>
  );
}
