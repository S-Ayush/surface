// The result rows and what can be done with them (SPEC-023 §3.2 items 5 and 10 to 12; PLAN-023
// S19): arrows and J/K, the issue property keys on the focused row, selection with its bulk bar,
// and peek. Rows the replica doesn't hold can be opened and peeked, not edited.
import { useNavigate } from '@tanstack/react-router';
import { Checkbox } from '@surface/ui';
import { Search } from 'lucide-react';
import {
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type UIEvent,
} from 'react';
import { useApp } from '../../app/context.js';
import { useCommandContext } from '../../command-menu/context.js';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
import { announce } from '../issues/announcer.js';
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
  /** Footers and empty states, under the rows. */
  readonly children: ReactNode;
}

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
  const { sections, searches, onSearch, onOpen, onLeave, onEnd, moreNotLoaded, children } = props;
  const app = useApp();
  const navigate = useNavigate();
  const listRef = useRef<HTMLDivElement>(null);
  const [focusedId, setFocusedId] = useState<string>();
  const [selection, setSelection] = useState<Selection>(NO_SELECTION);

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

  const subject = (): IssueSubject | undefined => {
    if (focused?.visual.type !== 'issue') return undefined;
    const facts =
      app.readyStore === null ? undefined : readIssueFacts(app.readyStore.pool, focused.id);
    const { identifier } = focused.visual;
    return {
      id: focused.id,
      identifier: identifier === '' ? null : identifier,
      title: focused.title,
      teamKey: identifier.slice(0, identifier.lastIndexOf('-')),
      lifecycle: facts?.lifecycle ?? (focused.visual.archived ? 'archived' : 'live'),
      editable: facts?.lifecycle === 'live',
    };
  };
  useIssueCommands(subject, {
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
                <li key={text}>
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
                  <li key={hit.id} className={styles.item} data-checked={checked || undefined}>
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
                      onFocus={() => {
                        setFocusedId(hit.id);
                      }}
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
        <div data-peek>
          <PeekHost
            subject={
              focused?.visual.type === 'issue'
                ? {
                    issueId: focused.id,
                    identifier: focused.visual.identifier,
                    title: focused.title,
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
