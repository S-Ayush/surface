// The projects as Linear's table (SPEC-034 §7): one borderless row per project. J / K move
// between rows and Enter opens one, as in an issue list (the `list` scope).
import type { ProjectProperty, ProjectViewRow } from '@surface/domain';
import { Avatar, PriorityIcon, StatusIcon } from '@surface/ui';
import { Link } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import { useCommand } from '../../../shortcuts/ShortcutProvider.js';
import { focusMemory } from '../../issues/focus-model.js';
import { localToday } from '../../issues/useIssueRows.js';
import type { ProjectListRow } from '../project-rows.js';
import { dayLabel, priorityName, priorityValue, STATUS_GLYPHS } from './format.js';
import { ProjectIcon } from './ProjectIcon.js';
import { PROJECT_STATUS_NAMES } from '@surface/domain';
import styles from './projects.module.css';

interface Group {
  readonly key: string;
  readonly name: string;
  readonly deactivated?: boolean | undefined;
  readonly rows: readonly ProjectViewRow[];
}

const COLUMNS: readonly (readonly [ProjectProperty | 'issues', string])[] = [
  ['priority', 'Priority'],
  ['lead', 'Lead'],
  ['teams', 'Teams'],
  ['targetDate', 'Target date'],
  ['issues', 'Issues'],
  ['status', 'Status'],
];

export function ProjectsTable({
  groups,
  rows,
  grouped,
  properties,
  names,
  teamKeys,
  listKey,
}: {
  groups: readonly Group[];
  rows: readonly ProjectListRow[];
  grouped: boolean;
  properties: readonly ProjectProperty[];
  names: Readonly<Record<string, string>>;
  teamKeys: Readonly<Record<string, string>>;
  /** Where the focused row is remembered, to return to it from a project. */
  listKey: string;
}) {
  const table = useRef<HTMLDivElement>(null);
  const today = localToday();
  const byId = new Map(rows.map((row) => [row.id, row]));
  // The status column also carries the progress percentage.
  const shows = (column: ProjectProperty | 'issues') =>
    column === 'issues' ||
    properties.includes(column) ||
    (column === 'status' && properties.includes('progress'));
  const columns = COLUMNS.filter(([column]) => shows(column));

  const links = () => [...(table.current?.querySelectorAll<HTMLElement>('a[data-row]') ?? [])];
  const move = (step: number) => {
    const all = links();
    const at = all.findIndex((link) => link === document.activeElement);
    const next = at === -1 ? 0 : Math.min(all.length - 1, Math.max(0, at + step));
    all[next]?.focus();
  };
  // The page's list scope is the element around the table.
  const inTable = () => table.current?.parentElement?.contains(document.activeElement) === true;
  useCommand(
    'list:next',
    () => {
      move(1);
    },
    { when: inTable },
  );
  useCommand(
    'list:previous',
    () => {
      move(-1);
    },
    { when: inTable },
  );
  const order = groups.flatMap((group) => group.rows.map((row) => row.id));
  const remember = (id: string) => {
    focusMemory.remember(listKey, { focusedId: id, order, scrollTop: 0 });
  };
  // Back from a project, focus is on the row that was opened.
  useEffect(() => {
    const id = focusMemory.restore(listKey, order);
    if (id !== null) table.current?.querySelector<HTMLElement>(`a[data-id="${id}"]`)?.focus();
    // On arrival only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cell = (row: ProjectListRow, column: ProjectProperty | 'issues') => {
    switch (column) {
      case 'priority':
        return (
          <PriorityIcon priority={priorityValue(row.priority)} label={priorityName(row.priority)} />
        );
      case 'lead': {
        const name = row.leadId === null ? undefined : names[row.leadId];
        return name === undefined ? null : <Avatar name={name} size={20} />;
      }
      case 'teams':
        return row.teamIds.map((id) => teamKeys[id] ?? '').join(', ');
      case 'targetDate':
        return row.targetDate === null ? null : dayLabel(row.targetDate, today);
      case 'issues':
        return row.issueCount;
      case 'status':
      case 'progress':
        return (
          <span className={styles.statusCell}>
            <StatusIcon {...STATUS_GLYPHS[row.status]} label={PROJECT_STATUS_NAMES[row.status]} />
            {properties.includes('progress') && <span>{`${String(row.percent ?? 0)}%`}</span>}
          </span>
        );
    }
  };

  return (
    <div ref={table} role="table" aria-label="Projects" className={styles.table}>
      <div role="row" className={styles.headRow}>
        <span role="columnheader" className={styles.nameCell}>
          Name
        </span>
        {columns.map(([column, label]) => (
          <span key={column} role="columnheader" className={styles[`col_${column}`]}>
            {label}
          </span>
        ))}
      </div>
      {groups.map((group) => (
        <div key={group.key} role="rowgroup" aria-label={group.name}>
          {grouped && (
            <div role="row" className={styles.groupRow}>
              <span role="cell">
                {group.name}
                {group.deactivated === true && ' (deactivated)'}
                <span className={styles.muted}>{group.rows.length}</span>
              </span>
            </div>
          )}
          {group.rows.map(({ id }) => {
            const row = byId.get(id);
            if (row === undefined) return null;
            return (
              <div key={id} role="row" className={styles.row}>
                <span role="cell" className={styles.nameCell}>
                  <ProjectIcon icon={row.icon} color={row.color} />
                  <Link
                    to="/project/$id"
                    params={{ id }}
                    className={styles.rowLink}
                    data-row=""
                    data-id={id}
                    onFocus={() => {
                      remember(id);
                    }}
                    onClick={() => {
                      remember(id);
                    }}
                  >
                    {row.name}
                  </Link>
                </span>
                {columns.map(([column]) => (
                  <span key={column} role="cell" className={styles[`col_${column}`]}>
                    {cell(row, column)}
                  </span>
                ))}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
