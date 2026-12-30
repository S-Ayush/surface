// The result rows and what can be done with them (SPEC-023 §3.2 items 5 and 10 to 12; PLAN-023
// S19): arrows and J/K, the issue property keys on the focused row, selection with its bulk bar,
// and peek. Rows the replica doesn't hold can be opened and peeked, not edited.
import { useNavigate } from '@tanstack/react-router';
import { Checkbox } from '@surface/ui';
import { Search } from 'lucide-react';
import {
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type UIEvent,
} from 'react';
import { useApp } from '../../app/context.js';
import { useCommandContext } from '../../command-menu/context.js';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
import { announce } from '../issues/announcer.js';
import { issueMenuProps, useIssueMenuSource } from '../context-menu/issue-menu.js';
import { BulkBar } from '../issues/BulkBar.js';
import { readIssueFacts } from '../issues/issue-pickers.js';
import { PeekHost } from '../issues/Peek.js';
import {
  extendTo,
  NO_SELECTION,
  selectAll,
  toggle,
  type SelectableRow,
  type Selection,
} from '../issues/selection.js';
import { useIssueCommands, type IssueSubject } from '../issues/useIssueCommands.js';
import type { ResultRow } from './search-rows.js';
import { SearchResultRow } from './SearchResultRow.js';
import styles from './SearchPage.module.css';

export interface ResultSection {
  readonly id: string;
  readonly label: string;
  readonly hits: readonly ResultRow[];
}

export interface SearchResultsProps {
  readonly sections: readonly ResultSection[];
  readonly searches: readonly string[];
  readonly onSearch: (text: string) => void;
  /** A result is being opened. */
  readonly onOpen: () => void;
  /** Focus goes back to the field: `↑` above the first row, or `Esc`. */
  readonly onLeave: () => void;
  /** The list was scrolled near its end. */
  readonly onEnd: () => void;
  readonly moreNotLoaded: boolean;
  /** The query, filters and tab: the selection doesn't outlive them. */
  readonly resetKey: string;
  /** Footers and empty states, under the rows. */
  readonly children: ReactNode;
}

/** Focus in one of these still belongs to the row it was opened on. */
const OVERLAY = '[role="dialog"], [role="alertdialog"], [role="menu"]';

/** How close to the end, in pixels, the next page is asked for. */
const NEAR_END = 320;

function RowTarget({ id, label }: { id: string; label: string }) {
  useCommandContext({ kind: 'issue', ids: [id], label }, 'focus');
  return null;
}

function SelectionTarget({ ids }: { ids: readonly string[] }) {
  useCommandContext(
    {
      kind: 'issues',
      ids,
      label: ids.length === 1 ? '1 selected issue' : `${String(ids.length)} selected issues`,
    },
    'selection',
  );
  return null;
}

export function SearchResults(props: SearchResultsProps) {
  const { sections, searches, onSearch, onOpen, onLeave, onEnd, moreNotLoaded, resetKey } = props;
  const { children } = props;
  const app = useApp();
  const navigate = useNavigate();
  const listRef = useRef<HTMLDivElement>(null);
  const [focusedId, setFocusedId] = useState<string>();
  const [selection, setSelection] = useState<Selection>(NO_SELECTION);
  /** The row focus is on, or in an overlay opened from. */
  const holder = useRef<string>(undefined);
  const [seenKey, setSeenKey] = useState(resetKey);
  if (seenKey !== resetKey) {
    setSeenKey(resetKey);
    setSelection(NO_SELECTION);
  }

  const hits = sections.flatMap((section) => section.hits);
  const issues = hits.filter((hit) => hit.kind === 'issue');
  const selectable: SelectableRow[] = issues
    .filter((hit) => hit.held)
    .map((hit) => ({ rowKey: hit.id, issueId: hit.id }));
  // A row that left the results is no longer selected.
  const present = new Set(selectable.map((row) => row.issueId));
  const selected: Selection = {
    anchor: selection.anchor,
    ids: selection.ids.filter((id) => present.has(id)),
  };
  const focused = issues.find((hit) => hit.id === focusedId);
  // A row that left the list doesn't get focus back by returning to it.
  if (focusedId !== undefined && focused === undefined) setFocusedId(undefined);
  const current = selectable.find((row) => row.issueId === focused?.id);

  const select = (next: Selection) => {
    setSelection(next);
    const n = next.ids.length;
    announce(
      n === 0 ? 'Selection cleared' : `${String(n)} ${n === 1 ? 'issue' : 'issues'} selected`,
    );
  };
  const rowElements = () => [
    ...(listRef.current?.querySelectorAll<HTMLElement>('[data-result]') ?? []),
  ];
  const rowElement = (id: string) =>
    listRef.current?.querySelector<HTMLElement>(`[data-id="${id}"]`) ?? null;
  const refocus = () => {
    // After Radix has restored focus itself (it does so in a timeout of its own).
    window.setTimeout(() => {
      if (focusedId !== undefined) rowElement(focusedId)?.focus({ preventScroll: true });
    }, 0);
  };

  const subjectOf = (found: ResultRow | undefined): IssueSubject | undefined => {
    if (found?.visual.type !== 'issue') return undefined;
    const facts =
      app.readyStore === null ? undefined : readIssueFacts(app.readyStore.pool, found.id);
    const { identifier } = found.visual;
    return {
      id: found.id,
      identifier: identifier === '' ? null : identifier,
      title: found.title,
      teamKey: identifier.slice(0, identifier.lastIndexOf('-')),
      // Unheld rows: nothing to edit or delete, and the keys say why.
      lifecycle: facts?.lifecycle ?? 'live',
      editable: facts?.lifecycle === 'live',
      ...(found.held
        ? {}
        : { blocked: `${identifier} isn’t on this device, so it can’t be edited here.` }),
    };
  };
  // The issue menu of a result this device holds (SPEC-022 §3.11); others are only opened.
  const heldIssue = (id: string) => issues.find((hit) => hit.id === id && hit.held);
  useIssueMenuSource({
    selection: () => selected.ids,
    subject: (id) => subjectOf(heldIssue(id)),
    anchor: rowElement,
    refocus,
    rename: (id) => {
      const found = heldIssue(id);
      if (found !== undefined) void navigate({ href: found.path });
    },
  });
  useIssueCommands(() => subjectOf(focused), {
    anchor: () => (focused === undefined ? null : rowElement(focused.id)),
    onOverlayClosed: refocus,
    // No inline title edit here: the issue page has it.
    rename: () => {
      if (focused !== undefined) void navigate({ href: focused.path });
    },
    selection: () => selected.ids,
  });
  useCommand('list:select', () => {
    if (current !== undefined) select(toggle(selected, selectable, current));
  });
  useCommand('list:select-range', () => {
    if (current !== undefined) {
      select(extendTo(selected, selectable, selectable, current.rowKey, current.rowKey));
    }
  });
  const extendBy = (delta: 1 | -1) => {
    const at = selectable.findIndex((row) => row.issueId === focusedId);
    const target = selectable[at + delta];
    if (current === undefined || target === undefined) return;
    rowElement(target.issueId)?.focus();
    select(extendTo(selected, selectable, selectable, target.rowKey, current.rowKey));
  };
  useCommand('list:select-next', () => {
    extendBy(1);
  });
  useCommand('list:select-previous', () => {
    extendBy(-1);
  });
  useCommand('list:select-all', () => {
    select(selectAll(selected, selectable));
  });
  useCommand(
    'ui:escape',
    () => {
      select(NO_SELECTION);
    },
    { when: () => selected.ids.length > 0 },
  );

  // §3.2 item 3: when the server's list replaces the local one, focus stays on the same row,
  // or goes to the query field.
  useLayoutEffect(() => {
    const id = holder.current;
    if (id === undefined || document.activeElement !== document.body) return;
    const row = rowElement(id);
    if (row !== null) {
      row.focus({ preventScroll: true });
    } else {
      holder.current = undefined;
      onLeave();
    }
  });
  const onBlur = (event: FocusEvent<HTMLElement>) => {
    const from = event.target;
    // Where focus went is known once the event is over. A removed row is the effect's case.
    queueMicrotask(() => {
      const now = document.activeElement;
      if (!from.isConnected || listRef.current?.contains(now) || now?.closest(OVERLAY)) return;
      holder.current = undefined;
      setFocusedId(undefined);
    });
  };

  const onKey = (event: KeyboardEvent<HTMLElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const rows = rowElements();
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const step =
      event.key === 'ArrowDown' || event.key === 'j'
        ? 1
        : event.key === 'ArrowUp' || event.key === 'k'
          ? -1
          : 0;
    if (step !== 0 && at >= 0) {
      event.preventDefault();
      event.stopPropagation();
      if (at + step < 0) onLeave();
      else rows[Math.min(at + step, rows.length - 1)]?.focus();
      if (at + step >= rows.length - 1) onEnd();
    } else if (
      // §3.2 item 12: peek and the selection take `Esc` first.
      event.key === 'Escape' &&
      at >= 0 &&
      selected.ids.length === 0 &&
      listRef.current?.querySelector('[data-peek] aside') === null
    ) {
      event.preventDefault();
      event.stopPropagation();
      onLeave();
    }
  };
  const onScroll = (event: UIEvent<HTMLElement>) => {
    const list = event.currentTarget;
    if (list.scrollHeight - list.scrollTop - list.clientHeight < NEAR_END) onEnd();
  };
  const open = (event: MouseEvent, hit: ResultRow) => {
    if (event.shiftKey && hit.held && hit.kind === 'issue') {
      event.preventDefault();
      select(extendTo(selected, selectable, selectable, hit.id, focusedId ?? hit.id));
      return;
    }
    // A modified click keeps the browser's own behaviour (a new tab).
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    onOpen();
    void navigate({ href: hit.path });
  };

  const now = new Date();
  return (
    <>
      <div
        className={styles.results}
        ref={listRef}
        data-shortcut-scope="list"
        data-selecting={selected.ids.length > 0 || undefined}
        onBlur={onBlur}
        onKeyDown={onKey}
        onScroll={onScroll}
        role="presentation"
      >
        {searches.length > 0 && (
          <section aria-labelledby="search-recent-searches">
            <h2 id="search-recent-searches" className={styles.label}>
              Recent searches
            </h2>
            <ul className={styles.list}>
              {searches.map((text) => (
                <li
                  key={text}
                  onFocus={() => {
                    holder.current = undefined;
                    setFocusedId(undefined);
                  }}
                >
                  <button
                    type="button"
                    className={styles.row}
                    data-result
                    onClick={() => {
                      onSearch(text);
                    }}
                  >
                    <span className={styles.line}>
                      <Search className={styles.glass} aria-hidden="true" />
                      <span className={styles.title}>{text}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {sections.map((section) => (
          <section key={section.id} aria-labelledby={`search-${section.id}`}>
            <h2 id={`search-${section.id}`} className={styles.label}>
              {section.label}
            </h2>
            <ul className={styles.list}>
              {section.hits.map((hit) => {
                const issue = hit.visual.type === 'issue' ? hit.visual : undefined;
                const checked = selected.ids.includes(hit.id);
                return (
                  <li
                    key={hit.id}
                    className={styles.item}
                    data-checked={checked || undefined}
                    // The property keys are the `issue` scope's.
                    data-shortcut-scope={issue === undefined ? undefined : 'issue'}
                    // On the item, so focus on its checkbox also makes this the keys' issue.
                    onFocus={() => {
                      holder.current = hit.id;
                      setFocusedId(hit.id);
                    }}
                  >
                    {issue !== undefined && hit.held && (
                      <Checkbox
                        className={styles.check}
                        aria-label={`Select ${issue.identifier || hit.title}`}
                        checked={checked}
                        onCheckedChange={() => {
                          select(toggle(selected, selectable, { rowKey: hit.id, issueId: hit.id }));
                        }}
                      />
                    )}
                    <a
                      href={hit.path}
                      className={styles.row}
                      data-result
                      data-id={hit.id}
                      {...(issue !== undefined && hit.held ? issueMenuProps(hit.id) : {})}
                      onClick={(event) => {
                        open(event, hit);
                      }}
                    >
                      <SearchResultRow hit={hit} now={now} />
                    </a>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {children}
        {/* Focusable, so a click on the card's text keeps focus in the list and the card open. */}
        <div data-peek tabIndex={-1}>
          <PeekHost
            subject={
              focused?.visual.type === 'issue'
                ? {
                    issueId: focused.id,
                    identifier: focused.visual.identifier,
                    title: focused.title,
                    server: !focused.held,
                  }
                : undefined
            }
          />
        </div>
      </div>
      {focused !== undefined && focused.held && (
        <RowTarget
          id={focused.id}
          label={focused.visual.type === 'issue' ? focused.visual.identifier : focused.title}
        />
      )}
      {selected.ids.length > 0 && (
        <>
          <SelectionTarget ids={selected.ids} />
          <BulkBar
            issueIds={selected.ids}
            moreNotLoaded={moreNotLoaded}
            onClear={() => {
              select(NO_SELECTION);
            }}
            onOverlayClosed={refocus}
          />
        </>
      )}
    </>
  );
}
