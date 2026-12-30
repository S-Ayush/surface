// The issue page's activity stream (SPEC-012 §3.4 item 4, §7.4, D18; SPEC-013 §7; PLAN-012 S4b):
// history lines and comment threads in one list, oldest first, the newest 30 with "Show N earlier"
// above them. Presentational: the caller hands the items, the actor names and how a thread renders
// (`ThreadView`, which reads the comments' context). "Show N earlier" moves focus to the first
// item it reveals, since the button itself goes away.
import {
  activityActor,
  activityLines,
  parseHistoryChanges,
  type ActivityNames,
} from '@surface/domain';
import { Button } from '@surface/ui';
import {
  Archive,
  ArchiveRestore,
  Calendar,
  CircleDot,
  FileText,
  Gauge,
  Paperclip,
  Pencil,
  Plus,
  Tag,
  Trash2,
  Type,
  UserRound,
} from 'lucide-react';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { absoluteTime, agoLong } from '../comments/model.js';
import type { Thread } from '../comments/model.js';
import {
  showEarlierLabel,
  visibleActivity,
  type ActivityItem,
  type HistoryRow,
} from './activity-model.js';
import { agoText } from './issue-view.js';
import styles from './activity.module.css';

export interface ActivityStreamProps {
  readonly items: readonly ActivityItem[];
  /** The actor's name for an entry (from the replica by `actorId`; the stored names are in it). */
  readonly actorName: (entry: HistoryRow) => string;
  readonly now: Date;
  /** One thread as a list item (`ThreadView` renders an `li`). */
  readonly renderThread: (thread: Thread) => ReactNode;
  /** Names what M3 entries point at (issues, cycles, projects); without it they stay unnamed. */
  readonly names?: ActivityNames;
}

export function ActivityStream({
  items,
  actorName,
  now,
  renderThread,
  names,
}: ActivityStreamProps) {
  const [expanded, setExpanded] = useState(false);
  // Set by the click, read once the revealed items are in the DOM.
  const focusFirst = useRef(false);
  const list = useRef<HTMLOListElement>(null);
  const { earlier, shown } = visibleActivity(items, expanded);
  useEffect(() => {
    if (!focusFirst.current) return;
    focusFirst.current = false;
    // The first item's `article`: a history entry (focusable, not in the tab order) or a card.
    list.current?.firstElementChild?.querySelector<HTMLElement>('article')?.focus();
  });
  if (items.length === 0) return null;
  return (
    <div className={styles.stream} data-slot="activity">
      {earlier > 0 && (
        <Button
          variant="ghost"
          size="sm"
          className={styles.earlier}
          onClick={() => {
            setExpanded(true);
            focusFirst.current = true;
          }}
        >
          {showEarlierLabel(earlier)}
        </Button>
      )}
      <ol ref={list} className={styles.list} aria-label="Activity">
        {shown.map((item) =>
          item.kind === 'history' ? (
            <HistoryItem
              key={item.id}
              entry={item.entry}
              name={actorName(item.entry)}
              now={now}
              names={names}
            />
          ) : (
            <Fragment key={item.id}>{renderThread(item.thread)}</Fragment>
          ),
        )}
      </ol>
    </div>
  );
}

/** The small icon of an entry: its kind, or for an update the first field it changed. */
function eventIcon(entry: HistoryRow): ReactNode {
  switch (entry.kind) {
    case 'created':
      return <Plus />;
    case 'deleted':
      return <Trash2 />;
    case 'restored':
      return <ArchiveRestore />;
    case 'archived':
      return <Archive />;
    case 'relation_added':
    case 'relation_removed':
    case 'rolled_over':
    case 'moved_team':
    case 'updated':
      break;
  }
  const changes = parseHistoryChanges(entry.changes);
  if (changes.title) return <Type />;
  if (changes.status) return <CircleDot />;
  if (changes.priority) return <Gauge />;
  if (changes.assignee) return <UserRound />;
  if (changes.labels) return <Tag />;
  if (changes.estimate) return <Gauge />;
  if (changes.dueDate) return <Calendar />;
  if (changes.description) return <FileText />;
  if (changes.attachments) return <Paperclip />;
  return <Pencil />;
}

/**
 * One history entry: its lines as text (§7.4: never colour alone), the relative time with the full
 * one in a tooltip, and an `article` labelled with the actor and the time.
 */
export function HistoryItem({
  entry,
  name,
  now,
  names,
}: {
  entry: HistoryRow;
  name: string;
  now: Date;
  names?: ActivityNames | undefined;
}) {
  const lines = activityLines(entry, name, names);
  const who = entry.actorKind === 'system' ? 'Surface' : activityActor(name, entry.actorKind);
  const at = entry.createdAt;
  return (
    <li className={styles.item}>
      <span className={styles.icon} aria-hidden="true">
        {eventIcon(entry)}
      </span>
      <article className={styles.history} aria-label={`${who}, ${agoLong(at, now)}`} tabIndex={-1}>
        {lines.map((line, index) => (
          <p key={index} className={styles.line}>
            {line}
            {index === lines.length - 1 && (
              <>
                {' · '}
                <time className={styles.time} dateTime={at} title={absoluteTime(at)}>
                  {agoText(at, now)}
                </time>
              </>
            )}
          </p>
        ))}
      </article>
    </li>
  );
}
