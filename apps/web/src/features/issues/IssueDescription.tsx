// The issue page's description (SPEC-012 §3.4 item 3, §7.2, AC-12, AC-21, E5; PLAN-012 S4b).
//
// - Live: the replica's `IssueContent`, opened (and hydrated) while the page is mounted, in the
//   lazy editor; `content-saver.ts` decides when `issue.updateDescription` is sent. `Mod+Enter`
//   saves now and `Ctrl+Shift+I` focuses it (the `issue-page` scope). A `CONFLICT` is merged
//   without a question when the two edits don't touch; otherwise the banner and the review dialog
//   (SPEC-045 §4.3).
// - Read-only (archived, deleted, not in the replica): the document from `issue.get` or the
//   server-backed answer, shown with `DocView`.
// Skeleton while loading (the `Skeleton` fades in after 150 ms); "Available when online" offline
// when the content was never hydrated.
import { issueUpdateDescription } from '@surface/operations';
import type { DocNodeJSON } from '@surface/domain';
import { Issue } from '@surface/domain/model';
import type { RichTextEditorHandle } from '@surface/editor';
import { ConflictBanner, MergeDialog, Skeleton, toast } from '@surface/ui';
import { useRouter } from '@tanstack/react-router';
import type { SyncStore } from '@surface/sync-client';
import { reaction } from 'mobx';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { markdownWithMentions } from '../mentions/resolver.js';
import type { AppModel } from '../../app/AppModel.js';
import { structurallyEqual } from '../../app/equal.js';
import { useApp } from '../../app/context.js';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
import { useEditorUpload } from '../attachments/editor-upload.js';
import { CommentDoc, CommentEditor } from '../comments/editor-host.js';
import { hasContent } from '../comments/model.js';
import { copyText } from '../members/reset-link.js';
import {
  ContentSaver,
  MERGE_INVALID_MESSAGE,
  reviewParts,
  type ContentSnapshot,
  type ContentSource,
  type ContentTimers,
  type SavedContent,
} from '../content/content-saver.js';
import {
  changesDescription,
  DESCRIPTION_CONFLICT_MESSAGE,
  descriptionSendResult,
  ISSUE_DESCRIPTION_ADAPTER,
} from './description-adapter.js';
import { guardUnload, releaseUnload, saversOf } from './description-savers.js';
import { docInput } from './draft-adapter.js';
import { refusedTextToast } from './locked-refusal.js';
import { descriptionOf, useIssueContentView, type ContentView } from './server-issue.js';
import pageStyles from './issue-page.module.css';

export { DESCRIPTION_CONFLICT_MESSAGE };
export const DESCRIPTION_OFFLINE_MESSAGE = 'Available when online';

const BROWSER_TIMERS: ContentTimers = {
  setTimeout: (run, ms) => window.setTimeout(run, ms),
  clearTimeout: (handle) => {
    if (typeof handle === 'number') window.clearTimeout(handle);
  },
};

const GONE: ContentSnapshot = {
  saved: undefined,
  changes: [],
  refusals: [],
  abandoned: true,
};

/**
 * The store as the saver watches it (SPEC-012 D31): the replica's row, and the queue's unconfirmed
 * changes and recent refusals of this description, read together. Outlives the page: the saver
 * stops watching once what it holds is sent. `owner`: the store its saves go to; once the app no
 * longer has it, or it lost its queue to another tab, the saver's work is abandoned (a failed
 * resync isn't: it retries, and the queue keeps the save).
 */
export function storeDescriptionSource(
  app: AppModel,
  owner: SyncStore,
  issueId: string,
): ContentSource {
  // The team the row was last in. After a resync the store is `ready` before a public team the
  // person isn't in has its rows back, so only a loaded team can say the issue left it.
  let teamId: string | undefined;
  let asked = false;
  const read = (): ContentSnapshot => {
    const store = app.store;
    if (store !== owner || store.queueLost) return GONE;
    const issue = store.pool.get(Issue, issueId);
    if (issue !== undefined) teamId = issue.teamId;
    const loading =
      store.status === 'ready' &&
      issue === undefined &&
      teamId !== undefined &&
      store.teamLoadState(teamId) !== 'ready';
    // The page may be closed by now, with the team dropped from those opened: ask for it again.
    if (loading && !asked && teamId !== undefined) {
      const wanted = teamId;
      queueMicrotask(() => {
        store.openTeam(wanted);
      });
    }
    asked = loading;
    const unready = store.status !== 'ready' || loading;
    return {
      saved: descriptionOf(store.content.rows(issueId)['IssueContent']),
      unready,
      // Only a ready replica can say the issue left: while it reloads, rows are missing.
      gone:
        !unready &&
        (issue === undefined || issue.archivedAt !== null || issue.deletedAt !== null),
      changes: store.pending
        .filter(({ op, input }) => changesDescription(op, input, issueId))
        .flatMap(({ localKey }) => (localKey === undefined ? [] : [localKey])),
      refusals: store.rejections
        .filter(({ op, input }) => changesDescription(op, input, issueId))
        .flatMap(({ localKey, message }) =>
          localKey === undefined ? [] : [{ key: localKey, message }],
        ),
    };
  };
  return {
    read,
    watch: (changed) => reaction(read, changed, { equals: structurallyEqual }),
  };
}

/** The live issue's description, from the replica, editable. `subject`: "ENG-42", for toasts. */
export function LiveDescription({
  issueId,
  subject,
  onEdit,
}: {
  issueId: string;
  subject: string;
  /** The person typed: others see them as editing (SPEC-045 §5.2). */
  onEdit?: () => void;
}) {
  const content = useIssueContentView(issueId);
  const saved = useMemo(() => descriptionOf(content.rows['IssueContent']), [content.rows]);
  if (content.state !== 'ready') return <DescriptionState state={content.state} />;
  // An issue created before IssueContent existed has no row: nothing to edit (PLAN-011 S6).
  if (saved === undefined) return <ReadOnlyDescription doc={undefined} state="ready" />;
  return <EditableDescription issueId={issueId} subject={subject} saved={saved} onEdit={onEdit} />;
}

function EditableDescription({
  issueId,
  subject,
  saved,
  onEdit,
}: {
  issueId: string;
  subject: string;
  saved: SavedContent;
  onEdit: (() => void) | undefined;
}) {
  const app = useApp();
  const router = useRouter();
  // The saver reads the store itself (SPEC-012 D31): the row and the queue in one read, also
  // after the page closed, until what it holds is sent. A saver still holding this issue's text
  // from an earlier visit is taken back, with that text. `owner`: the store its saves go to, fixed
  // for the saver's life.
  const [{ saver, owner }] = useState(() => {
    const owner = app.store;
    const held = owner === null ? undefined : saversOf(owner).get(issueId);
    if (held !== undefined) return { saver: held, owner };
    const created: ContentSaver = new ContentSaver(saved, {
      adapter: ISSUE_DESCRIPTION_ADAPTER,
      onConflictAway: () => {
        toast({
          id: `description-conflict:${issueId}`,
          tone: 'danger',
          message: `Your changes to ${subject} conflict with someone else's.`,
          duration: Infinity,
          action: {
            label: 'Review',
            onAction: () => {
              router.history.push(`/issue/${subject}`);
            },
          },
        });
      },
      source:
        owner === null
          ? { read: () => GONE, watch: () => () => undefined }
          : storeDescriptionSource(app, owner, issueId),
      timers: BROWSER_TIMERS,
      subject,
      onStopped: () => {
        releaseUnload(created);
        if (owner === null) return;
        const savers = saversOf(owner);
        if (savers.get(issueId) === created) savers.delete(issueId);
      },
      send: async ({ baseVersion, description }, _shown, queued) => {
        const store = app.readyStore;
        // Thrown, so the saver reports it: the store never saw it.
        if (store === null || store !== owner) {
          throw new Error("Couldn't save the description. Try again.");
        }
        // The saver holds the text, so it reports every refusal itself, open page or not.
        const outcome = await store.dispatch(
          issueUpdateDescription,
          { issue: issueId, baseVersion, description: docInput(description) },
          {
            reportRejection: () => false,
            onQueued: ({ localKey }) => {
              queued(localKey);
            },
          },
        );
        return descriptionSendResult(outcome);
      },
      // Whatever it couldn't save comes with **Copy text**, so the typing isn't lost.
      onRefused: (message, doc) => {
        // The "Review" toast would lead to a page without the banner.
        if (!created.getState().conflict) toast.dismiss(`description-conflict:${issueId}`);
        toast(
          refusedTextToast(message, doc, {
            markdownOf: markdownWithMentions,
            copy: (text) => copyText(text, navigator.clipboard),
            show: toast,
          }),
        );
      },
    });
    return { saver: created, owner };
  });
  // Detaching (leaving the page, or stepping to another issue) saves what is unsaved; the saver
  // stays registered while it still holds text.
  useEffect(() => {
    if (owner !== null) saversOf(owner).set(issueId, saver);
    // Here, not at creation: StrictMode's first detach stops the saver and releases it.
    guardUnload(saver);
    return saver.attach();
  }, [owner, issueId, saver]);
  // A tab closed or hidden may never run React's cleanup: the queue keeps what is sent now. A save
  // already in flight when the tab closes holds back the next one (one in flight), so text typed
  // after it is lost (SPEC-012 D31 records the limit).
  useEffect(() => {
    const flush = () => {
      saver.saveNow();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') saver.saveNow();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [saver]);
  const state = useSyncExternalStore(saver.subscribe, saver.getState, saver.getState);
  const editor = useRef<RichTextEditorHandle>(null);
  const section = useRef<HTMLElement>(null);
  const uploadFile = useEditorUpload();
  const [reviewing, setReviewing] = useState(false);
  // A merged text goes into the editor at once, so no keystroke lands on the old one.
  useEffect(() => saver.onApply((doc) => editor.current?.show(doc)), [saver]);
  useCommand(
    'content:review-merge',
    () => {
      setReviewing(true);
    },
    { level: 'page', when: () => saver.getState().conflict && !saver.getState().newer },
  );

  // SPEC-012 §3.6, SPEC-014 §3.3: `Mod+Shift+U` with focus in the description inserts the file
  // inline; elsewhere the Attachments section answers it (this one is level `overlay`, so it wins).
  useCommand(
    'issue-page:attach-file',
    () => {
      editor.current?.openFileChooser();
    },
    {
      level: 'overlay',
      when: () => section.current?.contains(document.activeElement) === true,
    },
  );
  useCommand('issue-page:save-description', () => {
    saver.saveNow();
  });
  useCommand('issue-page:focus-description', () => {
    editor.current?.focus();
  });

  const copy = (doc: DocNodeJSON) => {
    void copyText(markdownWithMentions(doc), navigator.clipboard).then((ok) => {
      if (!ok) toast({ tone: 'danger', message: "Couldn't copy the text." });
    });
  };
  const copyMine = () => {
    copy(saver.getState().doc);
  };
  const offerCopy = (message: string, label: string, doc: DocNodeJSON) => {
    toast({
      message,
      duration: Infinity,
      action: {
        label,
        onAction: () => {
          copy(doc);
        },
      },
    });
  };
  const { theirs } = state;

  return (
    <section ref={section} aria-label="Description" className={pageStyles.description}>
      {state.conflict && (
        <ConflictBanner
          message={state.conflictMessage ?? DESCRIPTION_CONFLICT_MESSAGE}
          {...(state.newer
            ? // Overwriting or merging would destroy what the newer version wrote.
              { onCopy: copyMine }
            : {
                onReview: () => {
                  setReviewing(true);
                },
                onOverwrite: () => {
                  const replaced = saver.overwrite();
                  if (replaced !== undefined) {
                    offerCopy('You replaced the other version', 'Copy their version', replaced);
                  }
                },
              })}
          onDiscard={() => {
            const mine = saver.getState().doc;
            saver.discardAndReload();
            offerCopy('Your changes were discarded', 'Copy my text', mine);
          }}
        />
      )}
      {theirs !== undefined && !state.newer && (
        <MergeDialog
          open={reviewing}
          onOpenChange={setReviewing}
          parts={reviewParts(
            state.mergeBase,
            state.doc,
            theirs.doc,
            ISSUE_DESCRIPTION_ADAPTER.valid,
          )}
          renderBlocks={(blocks) => <CommentDoc doc={{ type: 'doc', content: blocks }} />}
          problem={(doc) =>
            ISSUE_DESCRIPTION_ADAPTER.valid?.(doc) === false ? MERGE_INVALID_MESSAGE : undefined
          }
          onSave={(doc) => {
            // Refused when a newer version arrived: the dialog is redrawn with it.
            if (saver.resolve(doc, theirs.version)) setReviewing(false);
          }}
        />
      )}
      <CommentEditor
        ref={editor}
        mode="description"
        value={state.doc}
        onChange={(doc) => {
          saver.edit(doc);
          onEdit?.();
        }}
        onBlur={() => {
          saver.blur();
        }}
        placeholder="Add description…"
        ariaLabel="Description"
        mentionScope={{ issueId }}
        onUploadFile={uploadFile}
        onError={(message) => {
          toast({ tone: 'danger', message });
        }}
      />
    </section>
  );
}

/** Loading or offline, before the content is in memory (SPEC-012 §7.2). */
function DescriptionState({ state }: { state: Exclude<ContentView['state'], 'ready'> }) {
  if (state === 'loading') {
    return (
      <section aria-label="Description" aria-busy="true" className={pageStyles.description}>
        <Skeleton width="80%" />
        <Skeleton width="60%" />
      </section>
    );
  }
  return (
    <section aria-label="Description" className={pageStyles.description}>
      <p className={pageStyles.placeholder}>
        {state === 'offline' ? DESCRIPTION_OFFLINE_MESSAGE : "Couldn't load the description."}
      </p>
    </section>
  );
}

/** A description that can't be edited here: shown, never sent. */
export function ReadOnlyDescription({
  doc,
  state,
}: {
  doc: DocNodeJSON | undefined;
  state: ContentView['state'];
}) {
  if (doc === undefined && state !== 'ready') return <DescriptionState state={state} />;
  return (
    <section aria-label="Description" className={pageStyles.description}>
      {doc !== undefined && hasContent(doc) ? (
        <CommentDoc doc={doc} />
      ) : (
        <p className={pageStyles.placeholder}>No description</p>
      )}
    </section>
  );
}
