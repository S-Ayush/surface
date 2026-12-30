// A project's description (SPEC-033 §7), in the issue description's editor. It is content, not
// replica data, so it is read and saved through the operations endpoint and needs a connection.
// Saved when focus leaves it and when the page closes; a stale save keeps the text (E-6).
import { isDocJson, type DocNodeJSON } from '@surface/domain';
import { projectGet, projectUpdateOverview } from '@surface/operations';
import { Button, Skeleton, toast } from '@surface/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { csrfFetch } from '../../app/http.js';
import { CommentEditor } from '../comments/editor-host.js';
import { postOperation } from '../files/operation.js';
import { docInput } from '../issues/draft-adapter.js';
import styles from './projects/projects.module.css';

const send = () =>
  csrfFetch(
    (url, init) => window.fetch(url, init),
    () => document.cookie,
  );

export function ProjectOverview({ projectId }: { projectId: string }) {
  const [doc, setDoc] = useState<DocNodeJSON | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [generation, setGeneration] = useState(0);
  const version = useRef(1);
  const draft = useRef<DocNodeJSON | null>(null);
  const saving = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    let current = true;
    let retry: number | undefined;
    const load = (left: number) => {
      void postOperation(send(), projectGet, { project: projectId }).then((answer) => {
        if (!current) return;
        if (!answer.ok) {
          // A restore shows on screen before the server has applied it: ask again shortly.
          if (answer.code === 'CONFLICT' && left > 0) {
            retry = window.setTimeout(() => {
              load(left - 1);
            }, 1000);
            return;
          }
          setProblem(
            answer.code === 'UNREACHABLE' ? 'The description is available online' : answer.message,
          );
          return;
        }
        const json: unknown = answer.result.overview.json;
        version.current = answer.result.version;
        draft.current = null;
        setProblem(null);
        setConflict(false);
        setDoc(isDocJson(json) ? json : null);
      });
    };
    load(3);
    return () => {
      current = false;
      window.clearTimeout(retry);
    };
  }, [projectId, generation]);

  // One save at a time, each against the version the one before it made.
  const save = useCallback(() => {
    saving.current = saving.current.then(async () => {
      const next = draft.current;
      if (next === null) return;
      draft.current = null;
      const answer = await postOperation(send(), projectUpdateOverview, {
        project: projectId,
        overview: docInput(next),
        baseVersion: version.current,
      });
      if (answer.ok) {
        version.current = answer.result.version;
        return;
      }
      draft.current ??= next;
      if (answer.code === 'CONFLICT') setConflict(true);
      else
        toast(answer.code === 'UNREACHABLE' ? 'Connect to save the description' : answer.message);
    });
  }, [projectId]);
  useEffect(() => save, [save]);

  return (
    <section className={styles.block} aria-labelledby="project-description">
      <h2 className={styles.blockTitle} id="project-description">
        Description
      </h2>
      {conflict && (
        <div role="alert" className={styles.conflict}>
          <span>Someone else changed the description. Copy your text, then reload.</span>
          <Button
            size="sm"
            onClick={() => {
              draft.current = null;
              setDoc(null);
              setGeneration((n) => n + 1);
            }}
          >
            Discard and reload
          </Button>
        </div>
      )}
      {problem !== null ? (
        <p className={styles.muted}>{problem}</p>
      ) : doc === null ? (
        <Skeleton width="60%" />
      ) : (
        <CommentEditor
          mode="description"
          value={doc}
          onChange={(next) => {
            draft.current = next;
          }}
          onBlur={save}
          placeholder="Add description…"
          ariaLabel="Project description"
          onError={(message) => {
            toast({ tone: 'danger', message });
          }}
        />
      )}
    </section>
  );
}
