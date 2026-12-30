// The sidebar's relation sections (SPEC-030 §7): Blocked by, Blocking, Related and Duplicate, each
// a list of status icon and title. "+" opens the command menu's issue search for that relation.
import { relationDelete } from '@surface/operations';
import { IconButton, StatusIcon } from '@surface/ui';
import { Link } from '@tanstack/react-router';
import { ChevronsUpDown, Plus, X } from 'lucide-react';
import { useCallback, useState } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { openPicker } from '../issues/pickers/picker-request.js';
import { submitMutation, toastIfFailed } from '../teams/submit.js';
import {
  RELATION_SECTIONS,
  relationSections,
  type RelationSection,
  type SideRelation,
} from './issue-side.js';
import styles from './issue-side.module.css';

/** Rows shown before "Show N more". */
export const RELATIONS_SHOWN = 4;

const PICKER = {
  blocked_by: 'blockedBy',
  blocks: 'blocking',
  related: 'related',
  duplicate: 'duplicate',
} as const;

export function RelationSections({ issueId, editable }: { issueId: string; editable: boolean }) {
  const app = useApp();
  const sections = useObserved(
    useCallback(
      () => (app.readyStore === null ? null : relationSections(app.readyStore.pool, issueId)),
      [app, issueId],
    ),
  );
  if (sections === null) return null;
  return (
    <>
      {RELATION_SECTIONS.map(({ key, title }) =>
        sections[key].length === 0 ? null : (
          <Section
            key={key}
            kind={key}
            title={title}
            issueId={issueId}
            rows={sections[key]}
            editable={editable}
          />
        ),
      )}
    </>
  );
}

function Section({
  kind,
  title,
  issueId,
  rows,
  editable,
}: {
  kind: RelationSection;
  title: string;
  issueId: string;
  rows: readonly SideRelation[];
  editable: boolean;
}) {
  const app = useApp();
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, RELATIONS_SHOWN);
  const hidden = rows.length - shown.length;
  return (
    <section className={styles.section} aria-label={title}>
      <div className={styles.headingRow}>
        <h3 className={styles.heading}>{title}</h3>
        {editable && (
          <IconButton
            size="sm"
            className={styles.quiet}
            aria-label={`Add to ${title.toLowerCase()}`}
            icon={<Plus />}
            onClick={(event) => {
              openPicker({
                kind: PICKER[kind],
                issueId,
                anchor: event.currentTarget,
                frame: 'menu',
              });
            }}
          />
        )}
      </div>
      <ul className={styles.list}>
        {shown.map((row) => (
          <li key={row.id} className={styles.item}>
            <Link
              to="/issue/$ref"
              params={{ ref: row.other.identifier }}
              className={styles.link}
              title={`${row.other.identifier} ${row.other.title}`}
            >
              <span role="img" aria-label={row.other.status.name} className={styles.icon}>
                <StatusIcon category={row.other.status.category} color={row.other.status.color} />
              </span>
              <span className={styles.name}>{row.other.title}</span>
            </Link>
            {editable && (
              <IconButton
                size="sm"
                className={styles.quiet}
                aria-label={`Remove relation with ${row.other.identifier}`}
                icon={<X />}
                onClick={(event) => {
                  const store = app.store;
                  if (store === null) return;
                  focusNeighbour(event.currentTarget);
                  void submitMutation(store, relationDelete, row.remove).then(toastIfFailed);
                }}
              />
            )}
          </li>
        ))}
      </ul>
      {hidden > 0 && (
        <button
          type="button"
          className={styles.more}
          onClick={() => {
            setAll(true);
          }}
        >
          <ChevronsUpDown aria-hidden="true" />
          {`Show ${String(hidden)} more`}
        </button>
      )}
    </section>
  );
}

/** Before a row goes: the next row's link, else the previous one, else the page's "..." menu. */
function focusNeighbour(removeButton: HTMLElement): void {
  const row = removeButton.closest('li');
  const next = row?.nextElementSibling ?? row?.previousElementSibling;
  const target =
    next?.querySelector<HTMLElement>('a') ??
    document.querySelector<HTMLElement>('[aria-label="More actions"]');
  target?.focus();
}
