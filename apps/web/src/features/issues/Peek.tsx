// Peek (SPEC-022 §3.8; PLAN-022 S27): `Space` shows the focused issue's title and description in
// a card without leaving the list. It takes no focus, so `J` and `K` move on and it follows.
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
import {
  Component,
  Suspense,
  lazy,
  useCallback,
  useRef,
  useState,
  type ReactNode,
  useEffect,
  useMemo,
} from 'react';
import { useApp } from '../../app/context.js';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
import { PagePresenceAvatars } from '../content/usePagePresence.js';
import type { ListRow } from './list-model.js';
import { useMentionText } from '../mentions/useMentions.js';
import { renderMentionChip } from '../mentions/MentionChip.js';
import { useRemoteDescription } from './peek-remote.js';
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

/** A `Space` held longer than this shows peek only while it is down (§3.8 item 1). */
const HOLD_MS = 300;

/**
 * Where the pointer rests over a list or board. What is under it is asked when `Space` is pressed:
 * the rows may have scrolled since it last moved.
 */
export function usePointerPlace() {
  const at = useRef<{ x: number; y: number } | null>(null);
  return useMemo(
    () => ({
      track: (event: { clientX: number; clientY: number }) => {
        at.current = { x: event.clientX, y: event.clientY };
      },
      leave: () => {
        at.current = null;
      },
      under: (selector: string): HTMLElement | null =>
        at.current === null
          ? null
          : (document
              .elementFromPoint(at.current.x, at.current.y)
              ?.closest<HTMLElement>(selector) ?? null),
    }),
    [],
  );
}

/**
 * Watches the `Space` that opened peek: released after `HOLD_MS` with no other key, it closes it.
 * Returns the way to stop watching.
 */
function watchHold(close: () => void): () => void {
  const since = performance.now();
  const stop = () => {
    window.removeEventListener('keydown', down, true);
    window.removeEventListener('keyup', up, true);
    window.removeEventListener('blur', released);
  };
  const released = () => {
    stop();
    if (performance.now() - since > HOLD_MS) close();
  };
  const down = (event: KeyboardEvent) => {
    // The held key repeating must not scroll the list; any other key makes it a toggle.
    if (event.key === ' ') event.preventDefault();
    else stop();
  };
  const up = (event: KeyboardEvent) => {
    if (event.key === ' ') released();
  };
  window.addEventListener('keydown', down, true);
  window.addEventListener('keyup', up, true);
  window.addEventListener('blur', released);
  return stop;
}

export interface PeekSubject {
  readonly issueId: string;
  readonly identifier: string;
  readonly title: string;
  /** The list's row: the meta line. */
  readonly row?: ListRow;
  /** The replica doesn't hold it: its description comes from the server. */
  readonly server?: boolean;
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
  const hold = useRef<(() => void) | null>(null);
  useEffect(() => () => hold.current?.(), []);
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
      const opening = moved || !open;
      setOpen(opening);
      hold.current?.();
      hold.current = opening
        ? watchHold(() => {
            setOpen(false);
          })
        : null;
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
  // A search hit the replica doesn't hold has its description from `issue.get` (SPEC-023 §3.2).
  const remote = useRemoteDescription(subject.server === true ? subject.identifier : undefined);
  // Any other row it doesn't hold is read from the server, and nothing is stored (§3.8 item 4).
  const fetch = useCallback(
    (issueId: string) =>
      app.readyStore?.content.peek(issueId) ?? Promise.resolve({ state: 'offline' as const }),
    [app],
  );
  const fetched = useServerContent(
    subject.issueId,
    held === undefined && subject.server !== true,
    fetch,
    0,
  );
  const local = useIssueContentView(held === undefined ? '' : subject.issueId);
  const content = fetched ?? local;
  const description =
    remote === undefined ? descriptionOf(content.rows['IssueContent']) : remote.description;
  const state = remote?.state ?? content.state;
  const text = useMentionText(description?.doc);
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
        <PagePresenceAvatars subject={`issue:${subject.issueId}`} />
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
              <DocView doc={description.doc} renderMention={renderMentionChip} />
            </Suspense>
          </DocBoundary>
        </div>
      ) : description !== undefined || state === 'ready' ? (
        <p className={styles.text}>No description</p>
      ) : state === 'loading' ? (
        <div aria-busy="true">
          <Skeleton width="80%" />
          <Skeleton width="60%" />
        </div>
      ) : (
        <p className={styles.text}>
          {state === 'offline' ? 'Available when online' : "Couldn't load the description."}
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
