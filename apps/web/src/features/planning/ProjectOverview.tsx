// A project's overview (SPEC-033 §7). It is content, not replica data, so it is read and saved
// through the operations endpoint and needs a connection.
import { projectGet, projectUpdateOverview } from '@surface/operations';
import { Button, toast } from '@surface/ui';
import { useEffect, useState } from 'react';
import { csrfFetch } from '../../app/http.js';
import { postOperation } from '../files/operation.js';
import styles from './planning.module.css';

const send = () =>
  csrfFetch(
    (url, init) => window.fetch(url, init),
    () => document.cookie,
  );

interface Loaded {
  readonly markdown: string;
  readonly version: number;
}

export function ProjectOverview({ projectId }: { projectId: string }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** The text being edited, or null while reading. */
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let current = true;
    void postOperation(send(), projectGet, { project: projectId }).then((answer) => {
      if (!current) return;
      if (answer.ok)
        setLoaded({ markdown: answer.result.overview.markdown, version: answer.result.version });
      else
        setProblem(
          answer.code === 'UNREACHABLE' ? 'The overview is available online' : answer.message,
        );
    });
    return () => {
      current = false;
    };
  }, [projectId]);

  const edit = async () => {
    // Read again first: the version to save against is the one being edited.
    const answer = await postOperation(send(), projectGet, { project: projectId });
    if (!answer.ok) {
      toast(answer.code === 'UNREACHABLE' ? 'Connect to edit the overview' : answer.message);
      return;
    }
    setLoaded({ markdown: answer.result.overview.markdown, version: answer.result.version });
    setDraft(answer.result.overview.markdown);
  };
  const save = async () => {
    if (loaded === null || draft === null) return;
    setSaving(true);
    const answer = await postOperation(send(), projectUpdateOverview, {
      project: projectId,
      overview: draft,
      baseVersion: loaded.version,
    });
    setSaving(false);
    if (!answer.ok) {
      toast(answer.code === 'UNREACHABLE' ? 'Connect to save the overview' : answer.message);
      return;
    }
    setLoaded({ markdown: answer.result.overview.markdown, version: answer.result.version });
    setDraft(null);
  };

  return (
    <section className={styles.section} aria-labelledby="project-overview">
      <h2 className={styles.heading} id="project-overview">
        Overview
      </h2>
      {problem !== null ? (
        <p className={styles.muted}>{problem}</p>
      ) : loaded === null ? null : draft === null ? (
        <>
          {loaded.markdown.trim() !== '' && (
            <div className={styles.overview}>{loaded.markdown}</div>
          )}
          <div className={styles.row}>
            <Button size="sm" variant="ghost" onClick={() => void edit()}>
              {loaded.markdown.trim() === '' ? 'Add overview' : 'Edit overview'}
            </Button>
          </div>
        </>
      ) : (
        <>
          <textarea
            className={`${styles.control} ${styles.editor}`}
            aria-label="Project overview, in Markdown"
            value={draft}
            autoFocus
            onChange={(event) => {
              setDraft(event.target.value);
            }}
          />
          <div className={styles.row}>
            <Button size="sm" disabled={saving} onClick={() => void save()}>
              Save overview
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setDraft(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
