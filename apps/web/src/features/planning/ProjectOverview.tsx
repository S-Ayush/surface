// A project's description (SPEC-033 §7), in the issue description's editor. It is content, not
// replica data, so it is read and saved through the operations endpoint and needs a connection.
// Saved as the issue's description is: after 2 s without typing, on blur, and when the page is
// hidden or closed. Unsaved text outlives the page (`overview-draft.ts`); a stale save keeps it.
import { isDocJson, type DocNodeJSON } from '@surface/domain';
import { projectGet, projectUpdateOverview } from '@surface/operations';
import { Button, Skeleton, toast } from '@surface/ui';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { markdownWithMentions } from '../mentions/resolver.js';
import { useApp } from '../../app/context.js';
import { csrfFetch } from '../../app/http.js';
import { CommentEditor } from '../comments/editor-host.js';
import { postOperation } from '../files/operation.js';
import type { SavedDescription } from '../issues/description-save.js';
import { docInput } from '../issues/draft-adapter.js';
import { copyText } from '../members/reset-link.js';
import {
  copyTextToast,
  heldOverviewDraft,
  openOverviewDraft,
  type OverviewDraft,
  type OverviewDraftDeps,
} from './projects/overview-draft.js';
import styles from './projects/projects.module.css';

/** A browser lets a request outlive its page only up to 64 KiB of body. */
const KEEPALIVE_LIMIT = 60_000;

const send = () =>
  csrfFetch(
    (url, init) =>
      window.fetch(url, {
        ...init,
        keepalive: typeof init?.body === 'string' && init.body.length < KEEPALIVE_LIMIT,
      }),
    () => document.cookie,
  );

function copy(doc: DocNodeJSON): void {
  void copyText(markdownWithMentions(doc), navigator.clipboard).then((ok) => {
    toast(
      ok
        ? { message: 'Your text was copied' }
        : { tone: 'danger', message: "Couldn't copy your text. Select it and copy it." },
    );
  });
}

type Read =
  | { readonly ok: true; readonly saved: SavedDescription }
  | { readonly ok: false; readonly code: string; readonly message: string };

async function readOverview(projectId: string): Promise<Read> {
  const answer = await postOperation(send(), projectGet, { project: projectId });
  if (!answer.ok) return answer;
  const json: unknown = answer.result.overview.json;
  return isDocJson(json)
    ? { ok: true, saved: { doc: json, version: answer.result.version } }
    : { ok: false, code: 'UNREADABLE', message: "Couldn't load the description." };
}

const offlineOr = (read: { code: string; message: string }): string =>
  read.code === 'UNREACHABLE' ? 'The description is available online' : read.message;

export function ProjectOverview({
  projectId,
  projectName,
}: {
  projectId: string;
  projectName: string;
}) {
  const app = useApp();
  // The draft belongs to the session that typed it.
  const [owner] = useState<object>(() => app.store ?? app);
  const [draft, setDraft] = useState(() => heldOverviewDraft(owner, projectId));
  const [problem, setProblem] = useState<string | null>(null);

  const deps = useCallback(
    (): OverviewDraftDeps => ({
      name: projectName,
      alive: () => owner === app || app.store === owner,
      send: ({ baseVersion, doc }) =>
        postOperation(send(), projectUpdateOverview, {
          project: projectId,
          overview: docInput(doc),
          baseVersion,
        }),
      copy,
      toast: (options) => {
        toast(options);
      },
    }),
    // The name a draft was opened with is good enough for its toasts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [app, owner, projectId],
  );

  useEffect(() => {
    let current = true;
    let retry: number | undefined;
    const held = heldOverviewDraft(owner, projectId);
    const restored = held?.saver.getState();
    if (restored?.dirty === true) {
      toast(copyTextToast(projectId, 'Your unsaved description was restored.', restored.doc, copy));
    }
    const load = (left: number) => {
      void readOverview(projectId).then((read) => {
        if (!current) return;
        if (!read.ok) {
          // A restore shows on screen before the server has applied it: ask again shortly.
          if (read.code === 'CONFLICT' && left > 0) {
            retry = window.setTimeout(() => {
              load(left - 1);
            }, 1000);
            return;
          }
          setProblem(offlineOr(read));
          return;
        }
        const opened = openOverviewDraft(owner, projectId, read.saved, deps());
        setProblem(null);
        setDraft(opened);
        if (held !== undefined) opened.saver.saveNow();
      });
    };
    load(3);
    return () => {
      current = false;
      window.clearTimeout(retry);
    };
  }, [projectId, owner, deps]);

  return (
    <section className={styles.block} aria-labelledby="project-description">
      <h2 className={styles.blockTitle} id="project-description">
        Description
      </h2>
      {draft !== undefined ? (
        <OverviewEditor projectId={projectId} draft={draft} />
      ) : problem !== null ? (
        <p className={styles.muted}>{problem}</p>
      ) : (
        <Skeleton width="60%" />
      )}
    </section>
  );
}

function OverviewEditor({ projectId, draft }: { projectId: string; draft: OverviewDraft }) {
  const { saver } = draft;
  // Detaching (leaving the page) saves what is unsaved.
  useEffect(() => saver.attach(), [saver]);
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

  const discard = () => {
    // Read first: what to reload is what the server holds now.
    void readOverview(projectId).then((read) => {
      if (!read.ok) {
        toast(offlineOr(read));
        return;
      }
      draft.remote(read.saved);
      saver.discardAndReload();
    });
  };

  return (
    <>
      {state.conflict && (
        <div role="alert" className={styles.conflict}>
          <span>Someone else changed this description since you opened it.</span>
          <Button
            size="sm"
            onClick={() => {
              copy(state.doc);
            }}
          >
            Copy my text
          </Button>
          <Button size="sm" variant="primary" onClick={discard}>
            Discard and reload
          </Button>
        </div>
      )}
      <CommentEditor
        mode="description"
        mentionScope={{ projectId }}
        value={state.doc}
        onChange={(doc) => {
          saver.edit(doc);
        }}
        onBlur={() => {
          saver.blur();
        }}
        placeholder="Add description…"
        ariaLabel="Project description"
        onError={(message) => {
          toast({ tone: 'danger', message });
        }}
      />
    </>
  );
}
