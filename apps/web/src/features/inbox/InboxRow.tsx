// One Inbox row, two lines (SPEC-040 §7; PLAN-040 S6): unread dot, actor, the record and its
// status; then what happened and when. A button: the list moves focus between them.
import { Avatar, StatusIcon, SurfaceMark } from '@surface/ui';
import { FileText, FolderKanban } from 'lucide-react';
import type { ComponentPropsWithRef } from 'react';
import { shortAgo, whatHappened, type InboxEntry } from './inbox-model.js';
import styles from './Inbox.module.css';

export type InboxRowProps = Omit<ComponentPropsWithRef<'button'>, 'children'> & {
  entry: InboxEntry;
  /** The actor's name; "Surface" for the system. */
  actor: string;
  statusName: string | undefined;
  now: Date;
};

export function InboxRow({ entry, actor, statusName, now, ...props }: InboxRowProps) {
  const { row, record, state } = entry;
  const title =
    record.kind === 'issue' ? (
      <>
        <span className={styles.identifier}>{record.identifier}</span>
        <span className={styles.title}>{record.title}</span>
      </>
    ) : record.kind === 'project' ? (
      <span className={styles.title}>{record.name}</span>
    ) : record.kind === 'document' ? (
      <span className={styles.title}>{record.title}</span>
    ) : (
      <span className={styles.title} data-pending>
        {record.kind === 'offline' ? 'Available when online' : 'Loading…'}
      </span>
    );
  return (
    <button {...props} type="button" className={styles.row} data-state={state}>
      <span className={styles.dot} aria-hidden="true" />
      {row.actorId === null ? (
        <span className={styles.system}>
          <SurfaceMark />
        </span>
      ) : (
        <Avatar name={actor} size={24} aria-hidden="true" />
      )}
      <span className={styles.lines}>
        <span className={styles.line}>
          {state !== 'read' && (
            <span className={styles.spoken}>{state === 'unread' ? 'Unread. ' : 'Snoozed. '}</span>
          )}
          {title}
          {record.kind === 'issue' && (
            <StatusIcon
              category={record.status.category}
              {...(record.status.color === undefined ? {} : { color: record.status.color })}
              label={record.status.name}
              className={styles.status}
            />
          )}
          {record.kind === 'project' && <FolderKanban aria-hidden className={styles.status} />}
          {record.kind === 'document' && <FileText aria-hidden className={styles.status} />}
        </span>
        <span className={styles.line}>
          <span className={styles.what}>{whatHappened(row, record, actor, statusName)}</span>
          <time className={styles.when} dateTime={row.lastEventAt}>
            {shortAgo(row.lastEventAt, now)}
          </time>
        </span>
      </span>
    </button>
  );
}
