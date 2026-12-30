// Peek (SPEC-022 §3.8; PLAN-022 S27): `Space` shows the focused issue's title and description in
// a card without leaving the list. It takes no focus, so `J` and `K` move on and it follows.
import { docToText } from '@surface/editor/schema';
import { priorityLabel } from '@surface/domain';
import { Issue } from '@surface/domain/model';
import {
  Avatar,
  Badge,
  IconButton,
  LabelChip,
  PriorityIcon,
  Skeleton,
  StatusIcon,
} from '@surface/ui';
import { X } from 'lucide-react';
import { Component, Suspense, lazy, useCallback, useRef, useState, type ReactNode } from 'react';
import { useApp } from '../../app/context.js';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
import type { ListRow } from './list-model.js';
import styles from './Peek.module.css';
import { descriptionOf, useIssueContentView, useServerContent } from './server-issue.js';
import { readIssueFacts } from './issue-pickers.js';
import { agoText } from './issue-view.js';

// The renderer loads with the first peek, as for comments: it is not part of the list's bundle.
const DocView = lazy(() =>
  import('@surface/editor').then((module) => ({ default: module.DocView })),
);

/** A description that won't render, or a renderer that won't load, leaves the plain text. */
class DocBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** The breakpoint of the compact list (NFR-20): no room for a card beside it. */
const NARROW_QUERY = '(max-width: 767.98px)';

export interface PeekSubject {
  readonly issueId: string;
  readonly identifier: string;
  readonly title: string;
  /** The list's row: the meta line. */
  readonly row?: ListRow;
}

export function PeekHost({
  subject,
  onOpenPage,
  focusHovered,
}: {
  subject: PeekSubject | undefined;
  /** Below 768 px `Space` opens the issue page instead (SPEC-022 §3.8 item 5). */
  onOpenPage?: () => void;
  /** Focuses the row under the pointer, if it isn't the focused one (§3.8 item 1). */
  focusHovered?: () => boolean;
}) {
  const [open, setOpen] = useState(false);
  useCommand(
    'list:peek',
    () => {
      // Peek follows focus, so moving to the hovered row shows that one.
      const moved = focusHovered?.() === true;
      if (
        onOpenPage !== undefined &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia(NARROW_QUERY).matches
      ) {
        onOpenPage();
        return;
      }
      setOpen(moved || !open);
    },
    // Space on a button inside a row presses the button (E20).
    { when: () => subject !== undefined && !(document.activeElement instanceof HTMLButtonElement) },
  );
  useCommand(
    'ui:escape',
    () => {
      setOpen(false);
    },
    // The chain is overlays → peek → selection → the page's own step (SPEC-022 §3.5): peek ranks
    // above the selection's step, whatever order the two mounted in.
    { when: () => open, level: 'page' },
  );
  if (!open || subject === undefined) return null;
  return (
    <PeekCard
      subject={subject}
      onClose={() => {
        setOpen(false);
      }}
    />
  );
}

function PeekCard({ subject, onClose }: { subject: PeekSubject; onClose: () => void }) {
  const app = useApp();
  const ready = app.readyStore;
  const held = ready?.pool.get(Issue, subject.issueId);
  // A row the replica doesn't hold is read from the server, and nothing is stored (§3.8 item 4).
  const fetch = useCallback(
    (issueId: string) =>
      app.readyStore?.content.peek(issueId) ?? Promise.resolve({ state: 'offline' as const }),
    [app],
  );
  const server = useServerContent(subject.issueId, held === undefined, fetch, 0);
  const local = useIssueContentView(held === undefined ? '' : subject.issueId);
  const content = server ?? local;
  const description = descriptionOf(content.rows['IssueContent']);
  const text = description === undefined ? '' : docToText(description.doc).trim();
  const lifecycle =
    ready === null || held === undefined
      ? undefined
      : readIssueFacts(ready.pool, subject.issueId)?.lifecycle;
  const before = useRef<HTMLElement | null>(null);
  const plain = <p className={styles.text}>{text}</p>;
  return (
    <aside
      className={styles.card}
      aria-label={`Peek: ${subject.identifier} ${subject.title}`}
      onFocus={(event) => {
        const from = event.relatedTarget;
        if (from instanceof HTMLElement && !event.currentTarget.contains(from)) {
          before.current = from;
        }
      }}
    >
      <div className={styles.head}>
        <span className={styles.identifier}>
          {[
            subject.identifier,
            subject.row?.status.name,
            held === undefined ? undefined : agoText(held.createdAt, new Date()),
          ]
            .filter((part) => part !== undefined && part !== '')
            .join(' · ')}
        </span>
        {lifecycle === 'archived' && <Badge>Archived</Badge>}
        {lifecycle === 'deleted' && <Badge>Deleted</Badge>}
        <IconButton
          size="sm"
          icon={<X />}
          aria-label="Close peek"
          onClick={() => {
            onClose();
            before.current?.focus({ preventScroll: true });
          }}
        />
      </div>
      <h2 className={styles.title}>{subject.title}</h2>
      {subject.row !== undefined && <Meta row={subject.row} />}
      {description !== undefined && text !== '' ? (
        <div className={styles.doc}>
          <DocBoundary key={subject.issueId} fallback={plain}>
            <Suspense fallback={plain}>
              <DocView doc={description.doc} />
            </Suspense>
          </DocBoundary>
        </div>
      ) : description !== undefined || content.state === 'ready' ? (
        <p className={styles.text}>No description</p>
      ) : content.state === 'loading' ? (
        <div aria-busy="true">
          <Skeleton width="80%" />
          <Skeleton width="60%" />
        </div>
      ) : (
        <p className={styles.text}>
          {content.state === 'offline' ? 'Available when online' : "Couldn't load the description."}
        </p>
      )}
    </aside>
  );
}

function Meta({ row }: { row: ListRow }) {
  return (
    <div className={styles.meta}>
      <span className={styles.item}>
        <StatusIcon category={row.status.category} color={row.status.color} />
        {row.status.name}
      </span>
      <span className={styles.item}>
        <PriorityIcon priority={row.priority} />
        {priorityLabel(row.priority)}
      </span>
      <span className={styles.item}>
        {row.assignee === null ? (
          'No assignee'
        ) : (
          <>
            <Avatar
              name={row.assignee.name}
              src={row.assignee.avatarUrl}
              size={20}
              aria-hidden="true"
            />
            {row.assignee.name}
          </>
        )}
      </span>
      {row.labels.map((label) => (
        <LabelChip key={label.id} name={label.name} color={label.color} />
      ))}
      {row.dueDate !== null && <span className={styles.item}>{`Due ${row.dueDate.label}`}</span>}
    </div>
  );
}
