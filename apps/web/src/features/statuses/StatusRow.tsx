// One status on the workflow page (SPEC-010 §3.1): the category icon in the status color, the
// name, a "Default" badge, "·" and the description, the issue count (the server's, from
// `issue.groupBy`; "—" until it answers and offline, §5), and a "…" menu. It is an option of the page's listbox in the
// `settings-row` scope: its keys are the registry's (rowKeys.ts), not handlers here.
import { Badge, Menu, StatusIcon, type MenuEntry } from '@surface/ui';
import { CircleCheck, GripVertical, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { useRowTarget } from '../context-menu/row-commands.js';
import styles from './statuses.module.css';
import { STATUS_ROW_ATTRIBUTE } from './rowKeys.js';
import { canMakeDefault, descriptionText, isSystemStatus, type StatusItem } from './model.js';

export type StatusRowProps = {
  readonly status: StatusItem;
  readonly isDefault: boolean;
  /** Issues on the status, live and archived; undefined shows "—". */
  readonly issueCount: number | undefined;
  readonly canEdit: boolean;
  /** The row the listbox's roving tab stop is on. */
  readonly active: boolean;
  readonly dragging: boolean;
  readonly onFocus: () => void;
  readonly onEdit: () => void;
  /** `team.setDefaultStatus` for this status ("Make default", Backlog and Unstarted only). */
  readonly onMakeDefault: () => void;
  readonly onDelete: () => void;
  readonly onDragStart: (pointerId: number) => void;
};

const STATUS_COMMANDS: Readonly<Record<string, string>> = {
  Edit: 'status:edit',
  'Make default': 'status:make-default',
  'Delete…': 'status:delete',
};

export function StatusRow({
  status,
  isDefault,
  issueCount,
  canEdit,
  active,
  dragging,
  onFocus,
  onEdit,
  onMakeDefault,
  onDelete,
  onDragStart,
}: StatusRowProps) {
  const system = isSystemStatus(status);
  const description = descriptionText(status);
  const menu: MenuEntry[] =
    canEdit && !system
      ? [
          { type: 'item', label: 'Edit', icon: <Pencil size={16} />, onSelect: onEdit },
          ...(canMakeDefault(status, isDefault)
            ? [
                {
                  type: 'item' as const,
                  label: 'Make default',
                  icon: <CircleCheck size={16} />,
                  onSelect: onMakeDefault,
                },
              ]
            : []),
          { type: 'item', label: 'Delete…', icon: <Trash2 size={16} />, onSelect: onDelete },
        ]
      : [];
  // The row's commands (SPEC-022 §3.11), the `⋯` button's items under stable ids.
  const contextMenu = useRowTarget(
    'status',
    status.name,
    menu.flatMap((item) =>
      item.type === 'item'
        ? [
            {
              id: STATUS_COMMANDS[item.label] ?? 'status:edit',
              title:
                item.label === 'Make default'
                  ? item.label
                  : `${item.label.replace('…', '')} status…`,
              destructive: item.label === 'Delete…',
              run: item.onSelect,
            },
          ]
        : [],
    ),
    status.id,
  );
  return (
    <div
      role="option"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      data-shortcut-scope="settings-row"
      {...{ [STATUS_ROW_ATTRIBUTE]: status.id }}
      data-dragging={dragging || undefined}
      className={styles.row}
      {...contextMenu}
      onFocus={onFocus}
    >
      {canEdit && !system ? (
        <span
          className={styles.grip}
          aria-hidden="true"
          onPointerDown={(event) => onDragStart(event.pointerId)}
        >
          <GripVertical size={16} />
        </span>
      ) : (
        <span className={styles.grip} aria-hidden="true" />
      )}
      <StatusIcon category={status.category} color={status.color} />
      <span className={styles.rowMain}>
        <span className={styles.rowTitle}>{status.name}</span>
        {isDefault && <Badge variant="accent">Default</Badge>}
        {system && <Badge>System</Badge>}
        {description !== undefined && <span className={styles.rowMeta}>· {description}</span>}
      </span>
      {issueCount === undefined ? (
        <span className={styles.count} title="Issue counts show when you're online">
          <span aria-label="Issue count not available">—</span>
        </span>
      ) : (
        <span className={styles.count} aria-label={issueCountLabel(issueCount)}>
          {issueCount}
        </span>
      )}
      {canEdit && !system ? (
        <Menu
          align="end"
          trigger={
            <button
              type="button"
              className={styles.menuButton}
              aria-label={`Actions for ${status.name}`}
              // The row's keys cover these; Tab goes row to row (settings-row keys).
              tabIndex={-1}
            >
              <MoreHorizontal size={16} aria-hidden="true" />
            </button>
          }
          items={menu}
        />
      ) : (
        <span className={styles.menuSpace} />
      )}
    </div>
  );
}

function issueCountLabel(count: number): string {
  return `${count} ${count === 1 ? 'issue' : 'issues'}`;
}
