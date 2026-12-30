// The issue page (SPEC-012 §3.4; PLAN-012 S4 and S4b): header, title, description, the slots later
// slices fill (reactions, attachments, the activity stream with comments), and the properties
// panel. It renders one `IssueView`, from the replica (live, editable) or from `issue.get`
// (read-only), chosen by `chooseIssueSource`. The read-only view reads its activity, comments and
// reactions from one `content.peek` answer (`server-issue.ts`), never from the replica.
import { reaction } from 'mobx';
import {
  Badge,
  Button,
  EditableTitle,
  EmptyState,
  IconButton,
  Menu,
  Skeleton,
  StatusIcon,
  usePlatform,
  type MenuEntry,
} from '@surface/ui';
import { issueUpdate } from '@surface/operations';
import { Link, useLocation, useNavigate, useRouter } from '@tanstack/react-router';
import {
  ArchiveRestore,
  ArrowDown,
  ArrowRightLeft,
  Bell,
  BellOff,
  ArrowUp,
  Copy,
  CornerLeftUp,
  GitBranch,
  Hash,
  Link as LinkIcon,
  ListTree,
  MoreHorizontal,
  PanelRight,
  Paperclip,
  Trash2,
  WifiOff,
  Workflow,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { parseIssueRef, type DocNodeJSON } from '@surface/domain';
import type { ContentPeek } from '@surface/sync-client';
import { SyncStoreProvider, usePrefetchContent } from '@surface/sync-react';
import { Issue, Team, User } from '@surface/domain/model';
import { issueSummary, usePlanningFacts } from '../planning/issue-side.js';
import { MoveToTeam } from '../planning/MoveToTeam.js';
import { planningRequests } from '../planning/planning-request.js';
import { RelationSections } from '../planning/RelationSections.js';
import { ancestorLinks } from '../planning/planning-data.js';
import { FavoriteButton } from '../favorites/FavoriteButton.js';
import { useRecordOpened } from '../recents/use-record-opened.js';
import { useReplicaReloads } from '../../app/replica-reload.js';
import { useApp, useObserved } from '../../app/context.js';
import { PresenceHeader, PresenceNotice, usePresenceAnnounce } from '../content/usePagePresence.js';
import { useCommandContext } from '../../command-menu/context.js';
import { askDelete } from './delete-flow.js';
import { lifecycleEvents } from '../archive/lifecycle-events.js';
import { restorable, useLifecycleCommands } from '../archive/useLifecycleCommands.js';
import { shortcutsFor } from '../../command-menu/sources/shortcuts.js';
import { structurallyEqual } from '../../app/equal.js';
import { PageHeader } from '../../shell/PageHeader.js';
import { useCommand, useCommandRegistry, usePageScope } from '../../shortcuts/ShortcutProvider.js';
import { isTypingTarget } from '../../shortcuts/engine.js';
import styles from '../../pages/Pages.module.css';
import { submitMutation, toastIfFailed } from '../teams/submit.js';
import { openComposerWith } from './composer-request.js';
import { IssueNotFound } from './IssueNotFound.js';
import { LinkedCommentContext } from '../comments/linked-comment.js';
import { useReadOnOpen } from '../inbox/use-read-on-open.js';
import { useIssueApi } from './issue-api.js';
import { COPY_ITEMS, planCopy, runCopy, type CopyKind } from './copy-actions.js';
import { readListSource, wantsTitleEdit, withoutEditTitle } from './focus-model.js';
import {
  chooseIssueSource,
  findRejectedCreate,
  heldRejection,
  loadMissingIssue,
  storeTeamSubscription,
  type IssueLoadResult,
} from './issue-loader.js';
import {
  addressReplacement,
  poolIssueLookup,
  replaceAddress,
  resolveIssueAddress,
} from './issue-url.js';
import { issueViewFromPool, type IssueView } from './issue-view.js';
import type { MenuPageKind, PickerKind } from './issue-pickers.js';
import { usePanelMode } from './panel-layout.js';
import { openPicker } from './pickers/picker-request.js';
import { pageDescriptionReader } from './prefill.js';
import { PropertiesPanel } from './PropertiesPanel.js';
import { LiveDescription, ReadOnlyDescription } from './IssueDescription.js';
import {
  descriptionOf,
  ServerContentContext,
  useServerContent,
  type ServerContent,
} from './server-issue.js';
import { useIssueCommands } from './useIssueCommands.js';
import { ISSUE_PAGE_SLOTS } from './slots.js';
import { ActivityHeader } from '../subscriptions/ActivityHeader.js';
import { useFollows } from '../subscriptions/use-follows.js';
import { teamListPath, stepInfo, stepTarget, type Direction } from './source-list.js';
import pageStyles from './issue-page.module.css';

/** The issues an unconfirmed delete in this tab's queue deletes, lowercased. */
function pendingDeletes(pending: readonly { op: string; input?: unknown }[]): string[] {
  const ids: string[] = [];
  for (const { op, input } of pending) {
    if (typeof input !== 'object' || input === null) continue;
    const targets: unknown =
      op === 'issue.delete'
        ? [Reflect.get(input, 'issue')]
        : op === 'issue.bulkDelete'
          ? Reflect.get(input, 'issues')
          : [];
    if (!Array.isArray(targets)) continue;
    for (const issue of targets) if (typeof issue === 'string') ids.push(issue.toLowerCase());
  }
  return ids;
}

/** The replica's row for `issueRef`, the held create rejection, and the server's answer. */
function useIssueSource(issueRef: string) {
  const app = useApp();
  const api = useIssueApi();
  const ready = useObserved(
    useCallback(() => app.store !== null && app.store.status === 'ready', [app]),
  );
  const online = useObserved(useCallback(() => app.store?.connection === 'online', [app]));
  // The issue this ref last named: after a team move the ref no longer resolves in the replica,
  // and the page follows the issue to its new identifier (SPEC-031 §3).
  const [followed, setFollowed] = useState<{ readonly ref: string; readonly id: string }>();
  const followedId = followed?.ref === issueRef ? followed.id : undefined;
  const replica = useObserved(
    useCallback(() => {
      const store = app.store;
      if (store === null || store.status !== 'ready') return undefined;
      const address = resolveIssueAddress(issueRef, poolIssueLookup(store.pool));
      if (address.kind === 'found') return issueViewFromPool(store.pool, address.issue.id);
      return followedId === undefined ? undefined : issueViewFromPool(store.pool, followedId);
    }, [app, issueRef, followedId]),
  );
  if (replica !== undefined && followedId !== replica.id) {
    setFollowed({ ref: issueRef, id: replica.id });
  }
  const rejected = useObserved(
    useCallback(() => {
      const store = app.store;
      const parsed = parseIssueRef(issueRef);
      if (store === null || parsed?.by !== 'id') return undefined;
      return heldRejection(store.rejections, parsed.id);
    }, [app, issueRef]),
  );

  // Both are tied to the ref they were made for, so stepping to another issue never shows the
  // previous one while the next loads.
  // `view` undefined: the row is dropped for good, because the server answered NOT_FOUND or access
  // to its private team ended (SPEC-045 E-6, permissions §5).
  const [last, setLast] = useState<
    { readonly ref: string; readonly view: IssueView | undefined } | undefined
  >(undefined);
  // The team of the issue shown, once the replica has had it.
  const [held, setHeld] = useState<{ readonly ref: string; readonly teamId: string }>();
  // An answer from before the replica was reloaded is dropped: access may have changed since.
  const reloads = useReplicaReloads();
  const [loaded, setLoaded] = useState<
    { readonly ref: string; readonly reloads: number; readonly result: IssueLoadResult } | undefined
  >(undefined);
  const [attempt, setAttempt] = useState(0);
  const refresh = useWindowFocusCount();
  const inReplica = replica !== undefined;
  // A delete or restore not confirmed yet: the server's answer could predate it, so the page asks
  // once it is confirmed (the deleted state after a delete from this page, PLAN-012 S6 handoff).
  const lifecyclePending = useObserved(
    useCallback(
      () =>
        app.store?.pending.some(
          (p) =>
            p.op === 'issue.delete' ||
            p.op === 'issue.bulkDelete' ||
            p.op === 'issue.restore' ||
            p.op === 'issue.bulkRestore' ||
            p.op === 'issue.purge',
        ) === true,
      [app],
    ),
  );
  const deleting = useObserved(useCallback(() => pendingDeletes(app.store?.pending ?? []), [app]));
  // SPEC-015 E5: an Issue `D` (a purge) makes a read-only page ask again. The newest one's id is
  // enough: the page only asks while the replica doesn't hold its issue.
  const issueRemoved = useObserved(
    useCallback(
      () => app.store?.recentPackets.find((p) => p.model === 'Issue' && p.action === 'D')?.id,
      [app],
    ),
  );
  // The ref whose last server answer was a deleted issue: a not-found after it is a purge (E5).
  const [deletedSeen, setDeletedSeen] = useState<string | undefined>(undefined);
  // The issue this page shows as Deleted after deleting it here (PLAN-012 S6 handoff): from the
  // moment its delete is queued until the server's next answer, or until the row is back.
  const [deletedHere, setDeletedHere] = useState<string | undefined>(undefined);
  const replicaTeam = replica?.teamId ?? null;
  useEffect(() => {
    // SPEC-011 §5.7: opening one of a team's issues opens the team on demand, also when the replica
    // already holds the row (through `user:`, or a team opened before): it keeps the team in the
    // recently opened set and its content live. A member or private team is a no-op.
    if (replicaTeam !== null) app.store?.openTeam(replicaTeam);
  }, [app, replicaTeam]);
  // Adjusting state while rendering (react.dev "storing information from previous renders"): the
  // last row the replica had, shown read-only if it leaves the replica while open (E3).
  if (
    replica !== undefined &&
    (last?.ref !== issueRef || last.view === undefined || !structurallyEqual(replica, last.view))
  ) {
    setLast({ ref: issueRef, view: replica });
  }
  // An answer from before the row was (again) in the replica says nothing about it once it leaves.
  if (replica !== undefined && loaded?.ref === issueRef) setLoaded(undefined);

  useEffect(() => {
    // Nothing to fetch while the replica loads, while it holds the row, for a held rejection, or
    // while a delete or restore waits for its confirmation. A focus asks again (§3.4 item 8).
    if (!ready || inReplica || rejected !== undefined || lifecyclePending) return;
    let current = true;
    void loadMissingIssue(issueRef, {
      get: (ref) => api.get(ref),
      online: () => app.store?.connection === 'online',
      pool: app.store?.pool,
      subscribeTeam: storeTeamSubscription(app.store),
    }).then((result) => {
      if (!current) return;
      setLoaded({ ref: issueRef, reloads, result });
      // Asked after any delete was confirmed: an answer says what the issue is now. Offline or a
      // failure says nothing, so the last row stays Deleted.
      if (result.kind === 'remote' || result.kind === 'not-found') setDeletedHere(undefined);
      if (result.kind === 'remote') {
        setDeletedSeen(result.view.lifecycle === 'deleted' ? issueRef : undefined);
      }
    });
    return () => {
      current = false;
    };
  }, [
    app,
    api,
    issueRef,
    ready,
    online,
    inReplica,
    rejected,
    attempt,
    lifecyclePending,
    refresh,
    issueRemoved,
    reloads,
  ]);

  const lastView = last?.ref === issueRef ? last.view : undefined;
  const loadedHere =
    loaded?.ref === issueRef && loaded.reloads === reloads ? loaded.result : undefined;
  const shownId = (
    lastView?.id ?? (loadedHere?.kind === 'remote' ? loadedHere.view.id : undefined)
  )?.toLowerCase();
  // SPEC-015 §3.4 (PLAN-015 S4): the user's own restore, delete or purge of this issue, once
  // answered, makes the page ask again; a quick answer may never show as pending.
  useEffect(() => {
    if (shownId === undefined) return;
    return lifecycleEvents.subscribe((event) => {
      if (event.kind !== 'restoring' && event.issueId.toLowerCase() === shownId) {
        setAttempt((n) => n + 1);
      }
    });
  }, [shownId]);
  if (replica === undefined && shownId !== undefined && deleting.includes(shownId)) {
    if (deletedHere !== shownId) setDeletedHere(shownId);
  } else if (deletedHere !== undefined && (replica !== undefined || deletedHere !== shownId)) {
    setDeletedHere(undefined);
  }
  const teamId = (replica ?? (loadedHere?.kind === 'remote' ? loadedHere.view : undefined))?.teamId;
  if (
    typeof teamId === 'string' &&
    (held?.ref !== issueRef || held.teamId !== teamId) &&
    app.store?.pool.get(Team, teamId) !== undefined
  ) {
    setHeld({ ref: issueRef, teamId });
  }
  // A public team stays in the replica, so one that leaves it is a private team the person can no
  // longer see: nothing kept from it stays, without asking the server, which may not answer.
  const heldTeam = held?.ref === issueRef ? held.teamId : undefined;
  const teamGone = useObserved(
    useCallback(() => {
      const store = app.store;
      if (heldTeam === undefined || store === null || store.status !== 'ready') return false;
      return store.pool.get(Team, heldTeam) === undefined;
    }, [app, heldTeam]),
  );
  const lost = teamGone && replica === undefined;
  if (lost && loadedHere?.kind === 'remote' && loadedHere.view.teamId === heldTeam) {
    setLoaded(undefined);
  }
  const dropped = last?.ref === issueRef && last.view === undefined;
  if (!dropped && (lost || (replica === undefined && loadedHere?.kind === 'not-found'))) {
    setLast({ ref: issueRef, view: undefined });
  }
  // The row left the replica. It stays on screen, read-only, only when that says nothing against
  // the person seeing it (SPEC-012 E3, SPEC-045 E-6): the server said it was archived or deleted,
  // this tab deleted it, or nothing was said because its team isn't loaded. Otherwise it is out of
  // sight until the server says what it is.
  const left = useHowIssueLeft(lastView?.id, reloads);
  const lastTeam = lastView?.teamId;
  const unloaded = useObserved(
    useCallback(() => {
      const store = app.store;
      if (typeof lastTeam !== 'string' || store === null) return false;
      return store.teamLoadState(lastTeam) !== 'ready';
    }, [app, lastTeam]),
  );
  // Asked of the queue too: the delete removes the row in the render that queues it, before
  // `deletedHere` has its new value.
  const own = shownId !== undefined && (deletedHere === shownId || deleting.includes(shownId));
  const keep = left === 'lifecycle' || own || (left === undefined && unloaded);
  const [hidden, setHidden] = useState<string>();
  if (replica !== undefined) {
    if (hidden !== undefined) setHidden(undefined);
  } else if (ready && lastView !== undefined && !keep && hidden !== issueRef) {
    setHidden(issueRef);
  }
  return {
    ready,
    refresh,
    purged: loadedHere?.kind === 'not-found' && deletedSeen === issueRef,
    retry: () => {
      setLoaded(undefined);
      setAttempt((n) => n + 1);
    },
    source: chooseIssueSource({
      replica,
      rejected,
      last: hidden === issueRef && left !== 'lifecycle' ? undefined : lastView,
      dropped,
      loaded: loadedHere,
      deletedHere: deletedHere !== undefined && deletedHere === shownId,
    }),
  };
}

/**
 * What the server said took the issue out of the replica: `lifecycle` (archived or deleted, so the
 * person still sees it) or `unseen` (a `D`: moved out of their sight, or purged). Undefined when
 * nothing was said. The store applies a batch's rows and records its packets in one step.
 * What was said before a reload says nothing after it: access may have changed since.
 */
function useHowIssueLeft(
  issueId: string | undefined,
  reloads: number,
): 'lifecycle' | 'unseen' | undefined {
  const app = useApp();
  const [left, setLeft] = useState<{
    readonly id: string;
    readonly reloads: number;
    readonly how: 'lifecycle' | 'unseen';
  }>();
  useEffect(() => {
    const store = app.store;
    if (store === null || issueId === undefined) return;
    let mark = store.recentPackets[0]?.id ?? 0;
    return reaction(
      () => ({
        newest: store.recentPackets[0]?.id ?? 0,
        present: store.pool.get(Issue, issueId) !== undefined,
      }),
      ({ newest, present }) => {
        const packet = store.recentPackets.find(
          (p) => p.id > mark && p.model === 'Issue' && p.rowId === issueId,
        );
        mark = newest;
        if (present) setLeft(undefined);
        else if (packet !== undefined) {
          const how = packet.action === 'D' ? 'unseen' : 'lifecycle';
          setLeft({ id: issueId, reloads, how });
        }
      },
    );
  }, [app, issueId, reloads]);
  return left?.id === issueId && left?.reloads === reloads ? left.how : undefined;
}

/** Counts the window's focus events: the read-only view asks the server again on each (§3.4). */
function useWindowFocusCount(): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const onFocus = () => {
      setCount((n) => n + 1);
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
    };
  }, []);
  return count;
}

/**
 * The page inside another one (SPEC-040 §7, the Inbox's detail; PLAN-040 S5): no breadcrumb
 * header, no page title, no stepping or `Esc` of its own, and the address is left alone.
 */
export interface Embedded {
  /** Its thread is opened and scrolled to, once. A later one doesn't move the page. */
  readonly commentId?: string | null;
}

export function IssuePage({ issueRef, embedded }: { issueRef: string; embedded?: Embedded }) {
  const { ready, source, retry, refresh, purged } = useIssueSource(issueRef);
  // As it was when the page opened: a new comment must not scroll what is being read.
  const [openedFor] = useState(() => embedded?.commentId ?? undefined);

  if (!ready) return null;
  switch (source.kind) {
    case 'loading':
      return <IssueLoading embedded={embedded !== undefined} />;
    case 'not-found':
      return embedded === undefined ? (
        <IssueNotFound issueRef={issueRef} purged={purged} />
      ) : (
        <Unavailable
          embedded
          title="This issue isn’t available"
          description="It was deleted, or you no longer have access to it."
        />
      );
    case 'error':
      return (
        <Unavailable
          embedded={embedded !== undefined}
          title="Couldn't load this issue"
          description="Something went wrong on our side. Try again in a moment."
          action={
            <Button variant="primary" onClick={retry}>
              Try again
            </Button>
          }
        />
      );
    case 'offline':
      return (
        <Unavailable
          embedded={embedded !== undefined}
          title="Available when online"
          description="Connect to open this issue."
        />
      );
    case 'create-rejected':
      return (
        <Unavailable
          embedded={embedded !== undefined}
          title={`This issue couldn't be created: ${source.message}`}
          description=""
          action={<RestoreInComposer issueRef={issueRef} />}
        />
      );
    case 'view':
      // Keyed by issue, so stepping to another one starts with fresh title-edit, drawer and address
      // state.
      return (
        <LinkedCommentContext key={source.view.id} value={openedFor}>
          <IssueBody
            view={source.view}
            readOnly={source.readOnly}
            refresh={refresh}
            {...(embedded === undefined ? {} : { embedded })}
          />
        </LinkedCommentContext>
      );
  }
}

/** E9: reopens the composer with what was sent (SPEC-012 §3.1 item 9). */
function RestoreInComposer({ issueRef }: { issueRef: string }) {
  const app = useApp();
  const commands = useCommandRegistry();
  const input = useObserved(
    useCallback(() => {
      const store = app.store;
      const parsed = parseIssueRef(issueRef);
      if (store === null || parsed?.by !== 'id') return undefined;
      return findRejectedCreate(store.rejections, parsed.id)?.input;
    }, [app, issueRef]),
    Object.is,
  );
  if (input === undefined) return null;
  return (
    <Button
      variant="primary"
      onClick={() => {
        openComposerWith({ kind: 'rejected', input }, (id) => commands.run(id));
      }}
    >
      Restore in composer
    </Button>
  );
}

function IssueLoading({ embedded }: { embedded: boolean }) {
  return (
    <>
      {!embedded && <PageHeader crumbs={['Issue']} title="Issue" />}
      <div className={pageStyles.loading} aria-busy="true" aria-label="Loading issue">
        <Skeleton width="60%" />
        <Skeleton />
        <Skeleton width="80%" />
      </div>
    </>
  );
}

function Unavailable({
  title,
  description,
  action,
  embedded = false,
}: {
  embedded?: boolean;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <>
      {!embedded && <PageHeader crumbs={['Issue']} title="Issue" />}
      <div className={styles.centered}>
        <EmptyState
          icon={<WifiOff />}
          title={title}
          {...(description === '' ? {} : { description })}
          {...(action === undefined ? {} : { action })}
        />
      </div>
    </>
  );
}

function IssueBody({
  view,
  readOnly,
  refresh,
  embedded,
}: {
  view: IssueView;
  readOnly: boolean;
  refresh: number;
  embedded?: Embedded;
}) {
  const inside = embedded !== undefined;
  const app = useApp();
  // The read-only view's activity, comments and reactions: one server answer, kept in memory.
  const peek = useCallback(
    (issueId: string): Promise<ContentPeek> =>
      app.readyStore?.content.peek(issueId) ?? Promise.resolve({ state: 'offline' }),
    [app],
  );
  const server = useServerContent(view.id, readOnly, peek, refresh);
  const navigate = useNavigate();
  const router = useRouter();
  const pathname = useLocation({ select: (location) => location.pathname });
  const routerState = useLocation({ select: (location) => location.state });
  const windowMode = usePanelMode();
  // Beside a list there is no room for the panel: it opens from the toolbar.
  const mode = inside && windowMode === 'inline' ? 'drawer' : windowMode;
  const [drawerOpen, setDrawerOpen] = useState(false);
  // Narrowing to one column drops an open drawer: the panel is on the page then, and widening
  // again must not bring a stale drawer back (SPEC-012 §7.3).
  if (mode === 'stacked' && drawerOpen) setDrawerOpen(false);
  // `Shift+R` on a list row opens the page with the title in edit mode (SPEC-012 §3.6).
  const [editing, setEditing] = useState(() => !inside && !readOnly && wantsTitleEdit(routerState));
  const now = new Date();

  // Embedded too, for the attach, link, comment and description keys. `J` and `K` are unavailable
  // there, so they fall through to the list beside the page (SPEC-040 §7).
  usePageScope('issue-page');
  useReadOnOpen(inside ? null : view.id);
  // The open issue is the target of the `issue` keys (shortcuts.md §3.4) wherever focus is: a
  // page load leaves it on the body. After `issue-page`, so this one is the more specific.
  usePageScope('issue');

  // The address the page is at: the router's location when it opened, then what the two
  // replaces made it (AC-13). Kept in a ref so a replace never re-renders or remounts the page.
  const address = useRef(pathname);
  useEffect(() => {
    if (inside) return;
    const next = addressReplacement(
      address.current,
      { id: view.id, number: view.number, title: view.title },
      view.teamKey,
    );
    if (next !== undefined) {
      // On purpose the router's location stays stale: `issue/$ref` and `issue/$ref/$slug` are
      // different routes, so telling the router would remount the page and lose focus and scroll.
      replaceAddress(window.history, next);
      address.current = next;
    }
  }, [inside, view.id, view.number, view.title, view.teamKey]);

  const source = inside ? undefined : readListSource(routerState);
  const position = source === undefined ? undefined : stepInfo(source.issueIds, view.id);
  const userName = useObserved(
    useCallback(() => {
      const store = app.store;
      const session = app.session;
      if (store === null || store.status !== 'ready' || session === null) return '';
      const user = store.pool.get(User, session.userId);
      return user?.displayName ?? '';
    }, [app]),
  );

  // Archived and deleted issues are not recorded (SPEC-023 E40, PLAN-023 S20).
  useRecordOpened('issue', view.lifecycle === 'live' ? view.id : null);
  const creatorHandle = useObserved(
    useCallback(() => {
      const pool = app.readyStore?.pool;
      const creatorId = pool?.get(Issue, view.id)?.creatorId;
      return creatorId === undefined ? undefined : pool?.get(User, creatorId)?.displayName;
    }, [app, view.id]),
  );

  const step = useCallback(
    (direction: Direction) => {
      // Read again at each press (E11): the ids in router state are the list's current ones.
      const target = stepTarget(readListSource(routerState)?.issueIds, view.id, direction);
      if (target === undefined) return;
      // `replace`, so the page is one history entry however far the user steps and Back (or Esc)
      // returns to the list.
      void navigate({
        to: '/issue/$ref',
        params: { ref: target },
        // The next issue opens normally, not in title edit mode.
        state: withoutEditTitle(routerState),
        replace: true,
      });
    },
    [navigate, routerState, view.id],
  );

  const goBack = useCallback(() => {
    // Esc and the browser's Back are the same step (SPEC-012 §3.3 item 8). From a list the page
    // is the entry after it, so going back pops it; without a list there is nothing to pop to.
    // The list restores its own focus and scroll from its focus memory when it comes back.
    if (source === undefined) {
      void navigate({ to: teamListPath(view.teamKey), replace: true });
    } else {
      router.history.back();
    }
  }, [navigate, router, source, view.teamKey]);

  // SPEC-012 §3.4 item 9, §4.2: Esc leaves a text field first (the field handles it), then goes back.
  useCommand('ui:escape', goBack, {
    level: 'fallback',
    when: () => !inside && !isTypingTarget(document.activeElement),
  });
  useCommand(
    'issue-page:next',
    () => {
      step('next');
    },
    { when: () => !inside },
  );
  useCommand(
    'issue-page:previous',
    () => {
      step('previous');
    },
    { when: () => !inside },
  );
  const editable = !readOnly && view.lifecycle === 'live' && view.teamId !== null;
  // For "Copy issue as Markdown" (§3.7), read when the copy runs: the replica's content on a live
  // page, the server's answer on a read-only one.
  const description = (): DocNodeJSON | null =>
    (readOnly
      ? (view.description ?? descriptionOf(server?.rows['IssueContent'])?.doc)
      : descriptionOf(app.readyStore?.content.rows(view.id)['IssueContent'])?.doc) ?? null;
  // The open issue is the command target (the chip in `Mod+K`, the property commands), and the
  // `issue` commands act on it (PLAN-012 S6).
  useCommandContext({ kind: 'issue', ids: [view.id], label: view.identifier ?? 'New issue' });
  useIssueCommands(
    () => ({
      id: view.id,
      identifier: view.identifier,
      title: view.title,
      teamKey: view.teamKey,
      lifecycle: view.lifecycle,
      editable,
      description: description(),
      // Read-only page: undefined until the server answers, null for an empty answer (§3.9 item 6).
      ...(readOnly ? { pageDescription: pageDescriptionReader(view.description, server) } : {}),
    }),
    {
      // The properties panel's pill; with the panel closed (the drawer), the page itself.
      anchor: (kind) =>
        document.querySelector(`[data-property="${kind}"]`) ??
        document.querySelector('[data-shortcut-scope="issue"]'),
      rename: () => {
        setEditing(true);
      },
    },
  );

  // Read on click, not in render: the origin is the browser's.
  const copyOf = (kind: CopyKind) => {
    const plan = planCopy(
      kind,
      { ...view, description: description() },
      window.location.origin,
      userName,
    );
    void runCopy(plan, navigator.clipboard);
  };
  // SPEC-015 §3.4 (PLAN-015 S4): Restore (`#`) on an archived or deleted issue until its
  // purgeAfter, and Permanently delete… for Admins on a deleted one. The menu items run the same
  // handlers as the key and `Mod+K`.
  const lifecycle = {
    id: view.id,
    identifier: view.identifier,
    title: view.title,
    lifecycle: view.lifecycle,
    deletedAt: view.deletedAt ?? null,
  };
  useLifecycleCommands(() => lifecycle);
  const present = view.lifecycle === 'live' ? (`issue:${view.id}` as const) : '';
  const onEdit = usePresenceAnnounce(present);
  const commands = useCommandRegistry();
  const isAdmin = useObserved(useCallback(() => app.isAdmin() === true, [app]));
  const deleteKeys = shortcutsFor('issue:delete')[0];
  const deleteHint = deleteKeys === undefined ? {} : { shortcut: deleteKeys };
  const restoreKeys = shortcutsFor('issue:restore')[0];
  const attachKeys = shortcutsFor('issue-page:attach-file')[0];
  // `Ctrl+L` is bound on macOS only (SPEC-012 D31): no hint elsewhere.
  const platform = usePlatform();
  const linkKeys = platform === 'mac' ? shortcutsFor('issue-page:link-url')[0] : undefined;
  const restoreHint = restoreKeys === undefined ? {} : { shortcut: restoreKeys };
  // An archived issue can still be deleted (§3.4); a deleted one only restored or purged.
  const deletable = (editable || view.lifecycle === 'archived') && view.identifier !== null;
  const lifecycleItems: MenuEntry[] = [
    ...(restorable(lifecycle)
      ? ([
          {
            type: 'item',
            label: 'Restore',
            icon: <ArchiveRestore />,
            ...restoreHint,
            onSelect: () => {
              commands.run('issue:restore');
            },
          },
        ] satisfies MenuEntry[])
      : []),
    ...(deletable
      ? ([
          {
            type: 'item',
            label: 'Delete',
            icon: <Trash2 />,
            ...deleteHint,
            onSelect: () => {
              if (view.identifier === null) return;
              askDelete({ issueId: view.id, identifier: view.identifier, title: view.title });
            },
          },
        ] satisfies MenuEntry[])
      : []),
    ...(isAdmin && view.lifecycle === 'deleted' && view.identifier !== null
      ? ([
          {
            type: 'item',
            label: 'Permanently delete…',
            icon: <Trash2 />,
            onSelect: () => {
              commands.run('issue:purge');
            },
          },
        ] satisfies MenuEntry[])
      : []),
  ];
  const teams = useObserved(
    useCallback(
      () =>
        app.readyStore?.pool
          .all(Team)
          .filter((team) => team.$archived !== true)
          .map((team) => ({ id: team.id, name: team.name }))
          .sort((a, b) => a.name.localeCompare(b.name)) ?? [],
      [app],
    ),
  );
  const openLink = (kind: MenuPageKind) => () => {
    const anchor = document.querySelector('[data-shortcut-scope="issue"]');
    openPicker({ kind, issueId: view.id, anchor, frame: 'menu' });
  };
  const item = (label: string, onSelect: () => void, icon?: ReactNode) => ({
    type: 'item' as const,
    label,
    onSelect,
    ...(icon === undefined ? {} : { icon }),
  });
  const linkItems: MenuEntry[] = editable
    ? [
        { type: 'separator' },
        item(
          'Add sub-issue',
          () => {
            planningRequests.open({ kind: 'subIssue', issueId: view.id });
          },
          <ListTree />,
        ),
        item('Set parent…', openLink('parent'), <CornerLeftUp />),
        {
          type: 'submenu',
          label: 'Add relation',
          icon: <Workflow />,
          items: [
            item('Blocked by…', openLink('blockedBy')),
            item('Blocking…', openLink('blocking')),
            item('Related to…', openLink('related')),
            item('Duplicate of…', openLink('duplicate')),
          ],
        },
        ...(teams.some((team) => team.id !== view.teamId)
          ? [
              {
                type: 'submenu' as const,
                label: 'Move to team',
                icon: <ArrowRightLeft />,
                items: teams
                  .filter((team) => team.id !== view.teamId)
                  .map((team) =>
                    item(team.name, () => {
                      planningRequests.open({
                        kind: 'moveTeam',
                        issueId: view.id,
                        teamId: team.id,
                      });
                    }),
                  ),
              },
            ]
          : []),
      ]
    : [];
  const { follows, toggle: toggleFollow } = useFollows(view.id);
  const subscribeKeys = shortcutsFor('issue:subscribe')[0];
  const menu: MenuEntry[] = [
    ...(follows === undefined
      ? []
      : ([
          {
            type: 'item',
            label: follows ? 'Unsubscribe' : 'Subscribe',
            icon: follows ? <BellOff /> : <Bell />,
            ...(subscribeKeys === undefined ? {} : { shortcut: subscribeKeys }),
            onSelect: toggleFollow,
          },
        ] satisfies MenuEntry[])),
    {
      type: 'submenu',
      label: 'Copy',
      icon: <Copy />,
      items: COPY_ITEMS.map(({ kind, label }) => ({
        type: 'item' as const,
        label,
        onSelect: () => {
          copyOf(kind);
        },
      })),
    },
    // SPEC-014 §3.1, §3.2: the Attachments section registers both while the issue can change.
    ...(editable
      ? ([
          { type: 'separator' },
          {
            type: 'item',
            label: 'Attach file…',
            icon: <Paperclip />,
            ...(attachKeys === undefined ? {} : { shortcut: attachKeys }),
            onSelect: () => {
              commands.run('issue-page:attach-file');
            },
          },
          {
            type: 'item',
            label: 'Link any URL to issue…',
            icon: <LinkIcon />,
            ...(linkKeys === undefined ? {} : { shortcut: linkKeys }),
            onSelect: () => {
              commands.run('issue-page:link-url');
            },
          },
        ] satisfies MenuEntry[])
      : []),
    ...linkItems,
    ...(lifecycleItems.length === 0 ? [] : [{ type: 'separator' } satisfies MenuEntry]),
    ...lifecycleItems,
  ];

  const saveTitle = (title: string) => {
    const store = app.store;
    if (store === null) return;
    void submitMutation(store, issueUpdate, { issue: view.id, title }).then(toastIfFailed);
  };

  const label = view.identifier ?? 'New issue';
  // The parents above this issue, when the replica holds them (SPEC-030 §1).
  const ancestors = useObserved(
    useCallback(
      () => (app.readyStore === null ? [] : ancestorLinks(app.readyStore.pool, view.id)),
      [app, view.id],
    ),
  );
  const badge =
    view.lifecycle === 'archived' ? 'Archived' : view.lifecycle === 'deleted' ? 'Deleted' : null;
  const listCrumb =
    view.lifecycle === 'archived'
      ? 'Archived issues'
      : view.lifecycle === 'deleted'
        ? 'Recently deleted issues'
        : null;

  const planning = usePlanningFacts(view.id);
  const parent = useObserved(
    useCallback(() => {
      const pool = app.readyStore?.pool;
      const parentId = pool?.get(Issue, view.id)?.parentId;
      return pool === undefined || !parentId ? undefined : issueSummary(pool, parentId);
    }, [app, view.id]),
  );
  const panel = (
    <PropertiesPanel
      view={view}
      now={now}
      planning={planning}
      {...(editable
        ? {
            onMilestone: (milestone: string | null) => {
              const store = app.store;
              if (store === null) return;
              void submitMutation(store, issueUpdate, { issue: view.id, milestone }).then(
                toastIfFailed,
              );
            },
          }
        : {})}
      creatorHandle={creatorHandle}
      stacked={mode === 'stacked'}
      {...(editable
        ? {
            onPick: (kind: PickerKind, anchor: HTMLElement) => {
              openPicker({ kind, issueId: view.id, anchor });
            },
          }
        : {})}
    >
      <RelationSections issueId={view.id} editable={editable} />
    </PropertiesPanel>
  );

  const actions = (
    <>
      {position !== undefined && (
        <span className={pageStyles.position}>
          <span aria-live="polite">{`${position.position} / ${position.total}`}</span>
          <IconButton
            round
            aria-label="Next issue"
            icon={<ArrowDown />}
            disabled={position.next === undefined}
            onClick={() => {
              step('next');
            }}
          />
          <IconButton
            round
            aria-label="Previous issue"
            icon={<ArrowUp />}
            disabled={position.previous === undefined}
            onClick={() => {
              step('previous');
            }}
          />
        </span>
      )}
      <PresenceHeader subject={present} />
      {view.lifecycle === 'live' && view.number !== null && (
        <FavoriteButton target={{ issue: view.id }} />
      )}
      <IconButton round aria-label="Copy link" icon={<LinkIcon />} onClick={() => copyOf('url')} />
      <IconButton round aria-label="Copy ID" icon={<Hash />} onClick={() => copyOf('id')} />
      <IconButton
        round
        aria-label="Copy git branch name"
        icon={<GitBranch />}
        onClick={() => copyOf('branch')}
      />
      {mode === 'drawer' && (
        <IconButton
          round
          aria-label="Properties"
          aria-expanded={drawerOpen}
          icon={<PanelRight />}
          onClick={() => {
            setDrawerOpen((open) => !open);
          }}
        />
      )}
      <Menu
        align="end"
        trigger={<IconButton round aria-label="More actions" icon={<MoreHorizontal />} />}
        items={menu}
      />
    </>
  );

  return (
    <>
      {position !== undefined && (
        <PrefetchNeighbours
          {...(position.next === undefined ? {} : { next: position.next })}
          {...(position.previous === undefined ? {} : { previous: position.previous })}
        />
      )}
      {inside ? (
        <div className={pageStyles.toolbar}>
          <Link
            to="/issue/$ref"
            params={{ ref: label === 'New issue' ? view.id : label }}
            className={pageStyles.toolbarLink}
          >
            {label}
          </Link>
          {actions}
        </div>
      ) : (
        <PageHeader
          title={`${label} ${view.title}`}
          crumbs={[
            <Link key="team" to="/team/$key" params={{ key: view.teamKey }}>
              {view.teamKey}
            </Link>,
            listCrumb ?? (
              <Link key="issues" to="/team/$key" params={{ key: view.teamKey }}>
                Issues
              </Link>
            ),
            ...ancestors.map((ancestor) => (
              <Link key={ancestor.id} to="/issue/$ref" params={{ ref: ancestor.identifier }}>
                {`${ancestor.identifier} ${ancestor.title}`}
              </Link>
            )),
            `${label} ${view.title}`,
          ]}
          actions={actions}
        />
      )}
      {editable && <MoveToTeam issueId={view.id} />}
      <div className={pageStyles.layout} data-shortcut-scope="issue">
        <article className={pageStyles.column}>
          {parent !== undefined && (
            <div className={pageStyles.parent}>
              <span>Sub-issue of</span>
              <Link
                to="/issue/$ref"
                params={{ ref: parent.identifier }}
                className={pageStyles.parentLink}
              >
                <StatusIcon category={parent.status.category} color={parent.status.color} />
                <span>{`${parent.identifier} ${parent.title}`}</span>
              </Link>
              {editable && (
                <IconButton
                  size="sm"
                  aria-label="Remove parent"
                  icon={<X />}
                  onClick={() => {
                    const store = app.store;
                    if (store === null) return;
                    // The line goes away with the parent: focus moves to where it is set again.
                    document.querySelector<HTMLElement>('[aria-label="More actions"]')?.focus();
                    void submitMutation(store, issueUpdate, {
                      issue: view.id,
                      parent: null,
                    }).then(toastIfFailed);
                  }}
                />
              )}
            </div>
          )}
          <div className={pageStyles.titleRow}>
            <EditableTitle
              value={view.title}
              editing={editing}
              onEditingChange={setEditing}
              onSave={saveTitle}
              readOnly={readOnly}
            />
            {badge !== null && <Badge>{badge}</Badge>}
          </div>
          {mode === 'stacked' && panel}
          {editable ? (
            <StoreProvided>
              <LiveDescription issueId={view.id} subject={label} onEdit={onEdit} />
            </StoreProvided>
          ) : (
            <ReadOnlyDescription
              doc={view.description ?? descriptionOf(server?.rows['IssueContent'])?.doc}
              state={server?.state ?? 'loading'}
            />
          )}
          <PresenceNotice subject={present} />
          {readOnly
            ? server !== undefined && <ServerSlots view={view} server={server} />
            : view.teamId !== null && (
                <>
                  <Slots view={view} teamId={view.teamId} part="under-description" />
                  <ActivityHeader issueId={view.id} />
                  <Slots view={view} teamId={view.teamId} part="comments" />
                </>
              )}
        </article>
        {mode !== 'stacked' && (mode === 'inline' || drawerOpen) && (
          <aside className={mode === 'drawer' ? pageStyles.drawer : pageStyles.aside}>
            {panel}
          </aside>
        )}
      </div>
    </>
  );
}

/** The store for sync-react's hooks, wherever the page mounts (the shell provides it too). */
function StoreProvided({ children }: { children: ReactNode }) {
  const app = useApp();
  const store = app.readyStore;
  return store === null ? null : <SyncStoreProvider store={store}>{children}</SyncStoreProvider>;
}

/**
 * The read-only view's reactions and activity (§3.4 item 8): the same slots, fed by the server's
 * answer through `ServerContentContext` (`useIssueContentView`), with every write control hidden.
 * A slot reads `content.server` to know it is read-only.
 */
function ServerSlots({ view, server }: { view: IssueView; server: ServerContent }) {
  // `issue.get`'s attachments join the content answer: Attachment isn't a content model (PLAN-014 S5).
  const attachments = view.attachments;
  const value = useMemo(
    () => (attachments === undefined ? server : { ...server, attachments }),
    [server, attachments],
  );
  return (
    <ServerContentContext value={value}>
      <Slots view={view} teamId={view.teamId ?? ''} part="under-description" />
      <ActivityHeader issueId={view.id} />
      <Slots view={view} teamId={view.teamId ?? ''} part="comments" />
    </ServerContentContext>
  );
}

/**
 * `J` and `K` open these next (SPEC-012 §3.4): their content is prefetched (SPEC-011 §5.4). In its
 * own provider, as `Slots`, so the page works wherever it mounts.
 */
function PrefetchNeighbours({ next, previous }: { next?: string; previous?: string }) {
  const store = useApp().readyStore;
  if (store === null) return null;
  return (
    <SyncStoreProvider store={store}>
      <Prefetch ids={[next, previous].filter((id): id is string => id !== undefined)} />
    </SyncStoreProvider>
  );
}

function Prefetch({ ids }: { ids: readonly string[] }) {
  usePrefetchContent(ids);
  return null;
}

function Slots({
  view,
  teamId,
  part,
}: {
  view: IssueView;
  teamId: string;
  part: 'under-description' | 'comments';
}) {
  const app = useApp();
  const store = app.readyStore;
  const {
    reactions: Reactions,
    attachments: Attachments,
    comments: Comments,
    planning: Planning,
  } = ISSUE_PAGE_SLOTS;
  const props = { issueId: view.id, teamId };
  const slots =
    part === 'comments' ? (
      Comments !== null && <Comments {...props} />
    ) : (
      <>
        {Reactions !== null && <Reactions {...props} />}
        {/* The read-only view has no replica row to plan with. */}
        {Planning !== null && view.lifecycle === 'live' && <Planning {...props} />}
        {Attachments !== null && <Attachments {...props} />}
      </>
    );
  // The comment slots read the issue's content through sync-react (PLAN-013 S5). The shell already
  // provides the store; providing it here makes the page's slots work wherever the page mounts.
  return store === null ? null : <SyncStoreProvider store={store}>{slots}</SyncStoreProvider>;
}
