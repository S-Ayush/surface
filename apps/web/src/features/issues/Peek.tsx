// Peek (SPEC-022 §3.8; PLAN-022 S27): `Space` shows the focused issue's title and description in
// a card without leaving the list. It takes no focus, so `J` and `K` move on and it follows.
import { docToText } from '@surface/editor/schema';
import { IconButton, Skeleton } from '@surface/ui';
import { X } from 'lucide-react';
import { useState } from 'react';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
import styles from './Peek.module.css';
import { descriptionOf, useIssueContentView } from './server-issue.js';

export interface PeekSubject {
  readonly issueId: string;
  readonly identifier: string;
  readonly title: string;
}

export function PeekHost({ subject }: { subject: PeekSubject | undefined }) {
  const [open, setOpen] = useState(false);
  useCommand(
    'list:peek',
    () => {
      setOpen(!open);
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
  const content = useIssueContentView(subject.issueId);
  const description = descriptionOf(content.rows['IssueContent']);
  const text = description === undefined ? '' : docToText(description.doc).trim();
  return (
    <aside className={styles.card} aria-label={`Peek: ${subject.identifier} ${subject.title}`}>
      <div className={styles.head}>
        <span className={styles.identifier}>{subject.identifier}</span>
        <IconButton size="sm" icon={<X />} aria-label="Close peek" onClick={onClose} />
      </div>
      <h2 className={styles.title}>{subject.title}</h2>
      {text !== '' ? (
        <p className={styles.text}>{text}</p>
      ) : description !== undefined || content.state === 'ready' ? (
        <p className={styles.text}>No description</p>
      ) : content.state === 'loading' ? (
        <div aria-busy="true">
          <Skeleton width="80%" />
          <Skeleton width="60%" />
        </div>
      ) : (
        <p className={styles.text}>
          {content.state === 'offline'
            ? "The description isn't available offline."
            : "Couldn't load the description."}
        </p>
      )}
    </aside>
  );
}
