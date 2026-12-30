// `/search` (SPEC-023 §3.2; PLAN-023 S16): the field in the header row, result tabs as pills, the
// results, and recents while the field is empty. The query and Include archived are in the address
// (`replaceState`, so typing adds no history). Local results only until S17 (`search-server.ts`).
import { Button, EmptyState, IconButton, Menu, VisuallyHidden } from '@surface/ui';
import { useLocation, useNavigate, useRouter } from '@tanstack/react-router';
import { Menu as MenuIcon, Search, SlidersHorizontal } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { entityOf, recentsOf, type Entity } from '../../command-menu/entity.js';
import { useSearch } from '../../search/current.js';
import { addRecentSearch, readRecentSearches } from '../../search/recent-searches.js';
import type { SearchKind, SearchOptions } from '../../search/types.js';
import { useLayoutMode, useShell } from '../../shell/ShellContext.js';
import { usePageTitle } from '../../shell/usePageTitle.js';
import {
  ORDER_LABELS,
  readSearchDisplay,
  saveSearchDisplay,
  type SearchDisplay,
} from './display-preferences.js';
import { mergeServerResults, useServerSearch, type ServerHit } from './search-server.js';
import { readSearchQuery, writeSearchQuery } from './search-url.js';
import { SearchResultRow } from './SearchResultRow.js';
import styles from './SearchPage.module.css';

const TABS = [
  { id: 'all', label: 'All' },
  { id: 'issues', label: 'Issues' },
  { id: 'projects', label: 'Projects' },
] as const;
type Tab = (typeof TABS)[number]['id'];

const PAGE = 50;
/** Projects above the issues on the All tab. */
const ALL_PROJECTS = 5;

interface Section {
  readonly id: string;
  readonly label: string;
  readonly hits: readonly ServerHit[];
}

export function SearchPage() {
  usePageTitle('Search');
  const app = useApp();
  const navigate = useNavigate();
  const shellStore = useShell();
  const mode = useLayoutMode();
  const sidebar = useObserved(
    useCallback(() => shellStore.sidebarVisible(mode), [shellStore, mode]),
  );
  // A navigation to /search (from the menu) replaces what is typed. The query is read from the
  // router's history, which has the new address before `window.location` does.
  const { history } = useRouter();
  const href = useLocation({ select: (location) => location.href });
  const [query, setQuery] = useState(() => readSearchQuery(window.location.search).q);
  const [display, setDisplay] = useState<SearchDisplay>(() => {
    const saved = readSearchDisplay();
    const linked = readSearchQuery(window.location.search).includeArchived;
    return linked === undefined ? saved : { ...saved, includeArchived: linked };
  });
  const [seen, setSeen] = useState(href);
  if (seen !== href) {
    setSeen(href);
    setQuery(readSearchQuery(history.location.search).q);
  }
  const [tab, setTab] = useState<Tab>('all');
  const [limit, setLimit] = useState(PAGE);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const show = (q: string, includeArchived: boolean) => {
    const search = writeSearchQuery(window.location.search, {
      q,
      includeArchived: includeArchived ? undefined : false,
    });
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${search}`);
  };
  const type = (next: string) => {
    setQuery(next);
    setLimit(PAGE);
    show(next, display.includeArchived);
  };
  const change = (next: SearchDisplay) => {
    setDisplay(next);
    saveSearchDisplay(next);
    show(query, next.includeArchived);
  };

  // `autoFocus` alone loses to the router's own focus handling on a navigation.
  useEffect(() => {
    inputRef.current?.focus();
  }, [href]);

  const options = useMemo<SearchOptions>(
    () => ({
      limits: { issue: limit, project: PAGE },
      order: display.order,
      includeArchived: display.includeArchived,
    }),
    [limit, display],
  );
  const found = useSearch(query, options);
  const typed = query.trim() !== '';
  const server = useServerSearch(query, display.includeArchived, display.order);

  const view = useObserved(
    useCallback(() => {
      const store = app.readyStore;
      const userId = app.session?.userId ?? null;
      const empty = { issues: [], projects: [], recent: [], userId };
      if (store === null) return empty;
      const context = { pool: store.pool, labelTeamKey: undefined };
      const rows = (kind: SearchKind): Entity[] =>
        found.result.matches[kind].flatMap(
          (match) => entityOf(context, kind, match.id, match.ranges) ?? [],
        );
      return {
        issues: rows('issue'),
        projects: rows('project'),
        recent:
          userId === null
            ? []
            : recentsOf(context, userId).items.filter((item) => item.kind === 'issue'),
        userId,
      };
    }, [app, found.result]),
  );
  const issues = useMemo(
    () =>
      server === undefined ? view.issues : mergeServerResults(view.issues, server, () => false),
    [server, view.issues],
  );

  const sections: Section[] = !typed
    ? [{ id: 'recent', label: 'Recent issues', hits: view.recent }]
    : [
        ...(tab === 'issues'
          ? []
          : [
              {
                id: 'projects',
                label: 'Projects',
                hits: tab === 'all' ? view.projects.slice(0, ALL_PROJECTS) : view.projects,
              },
            ]),
        ...(tab === 'projects' ? [] : [{ id: 'issues', label: 'Issues', hits: issues }]),
      ];
  const shown = sections.filter((section) => section.hits.length > 0);
  const count = shown.reduce((n, section) => n + section.hits.length, 0);
  const total =
    (tab === 'projects' ? 0 : found.result.issueTotal) +
    (tab === 'issues' ? 0 : view.projects.length);
  // Read per render: the list changes only by opening a result, which leaves the page.
  const searches = !typed && view.userId !== null ? readRecentSearches(view.userId) : [];
  const settled = !found.pending && !found.incomplete && !found.unavailable;

  const rowElements = () => [
    ...(listRef.current?.querySelectorAll<HTMLElement>('[data-result]') ?? []),
  ];
  const onListKey = (event: KeyboardEvent<HTMLElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const rows = rowElements();
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const step =
      event.key === 'ArrowDown' || event.key === 'j'
        ? 1
        : event.key === 'ArrowUp' || event.key === 'k'
          ? -1
          : 0;
    if (step !== 0) {
      event.preventDefault();
      event.stopPropagation();
      if (at + step < 0) inputRef.current?.focus();
      else rows[Math.min(at + step, rows.length - 1)]?.focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      inputRef.current?.focus();
    }
  };
  const onFieldKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      rowElements()[0]?.focus();
    } else if (event.key === 'Escape') {
      // The page never goes back on Esc (§3.2 item 12).
      event.preventDefault();
      event.stopPropagation();
      if (query !== '') type('');
    }
  };

  const open = (event: MouseEvent, hit: ServerHit) => {
    // A modified click keeps the browser's own behaviour (a new tab).
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    if (typed && view.userId !== null) addRecentSearch(view.userId, query);
    void navigate({ href: hit.path });
  };

  const now = new Date();
  return (
    <div className={styles.page}>
      <header className={styles.header}>
        {(mode === 'drawer' || !sidebar) && (
          <IconButton
            aria-label={mode === 'drawer' ? 'Open sidebar' : 'Show sidebar'}
            aria-expanded={sidebar}
            aria-controls="sidebar"
            icon={<MenuIcon />}
            onClick={() => {
              shellStore.toggleSidebar(mode);
            }}
          />
        )}
        <VisuallyHidden>
          <h1>Search</h1>
        </VisuallyHidden>
        <Search className={styles.glass} aria-hidden="true" />
        <input
          ref={inputRef}
          className={styles.field}
          type="search"
          autoFocus
          aria-label="Search"
          placeholder="Search issues and projects…"
          value={query}
          maxLength={200}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            type(event.target.value);
          }}
          onKeyDown={onFieldKey}
        />
      </header>
      <div className={styles.toolbar}>
        <div className={styles.tabs} role="group" aria-label="Result type">
          {TABS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              className={styles.pill}
              aria-pressed={tab === id}
              onClick={() => {
                setTab(id);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <Menu
          align="end"
          trigger={
            <IconButton
              aria-label="Display options"
              variant="secondary"
              round
              icon={<SlidersHorizontal />}
            />
          }
          items={[
            { type: 'label', label: 'Ordering' },
            {
              type: 'radio',
              label: 'Ordering',
              value: display.order,
              options: ORDER_LABELS,
              onValueChange: (value) => {
                const order = ORDER_LABELS.find((o) => o.value === value)?.value;
                if (order !== undefined) change({ ...display, order });
              },
            },
            { type: 'separator' },
            {
              type: 'checkbox',
              label: 'Include archived',
              checked: display.includeArchived,
              onCheckedChange: (includeArchived) => {
                change({ ...display, includeArchived });
              },
            },
          ]}
        />
      </div>
      <div className={styles.results} ref={listRef} onKeyDown={onListKey} role="presentation">
        {!typed && searches.length > 0 && (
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
                      type(text);
                      inputRef.current?.focus();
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
        {shown.map((section) => (
          <section key={section.id} aria-labelledby={`search-${section.id}`}>
            <h2 id={`search-${section.id}`} className={styles.label}>
              {section.label}
            </h2>
            <ul className={styles.list}>
              {section.hits.map((hit) => (
                <li key={hit.id}>
                  <a
                    href={hit.path}
                    className={styles.row}
                    data-result
                    onClick={(event) => {
                      open(event, hit);
                    }}
                  >
                    <SearchResultRow hit={hit} now={now} />
                  </a>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {typed && tab !== 'projects' && found.result.issueTotal > limit && (
          <div className={styles.more}>
            <Button
              variant="ghost"
              onClick={() => {
                setLimit(limit + PAGE);
              }}
            >
              Show more issues
            </Button>
          </div>
        )}
        {typed && settled && count === 0 && (
          <div className={styles.empty}>
            <EmptyState
              icon={<Search />}
              title={`No results for “${query.trim()}”`}
              description="Searching titles and identifiers of issues on this device."
            />
          </div>
        )}
        {typed && found.incomplete && (
          <p className={styles.note}>Indexing issues… Some results may be missing.</p>
        )}
        {typed && found.unavailable && (
          <p className={styles.note}>Search is unavailable. Reload the page to try again.</p>
        )}
        {!typed && searches.length === 0 && view.recent.length === 0 && (
          <div className={styles.empty}>
            <EmptyState
              icon={<Search />}
              title="Search"
              description="Find issues and projects by identifier or title."
            />
          </div>
        )}
      </div>
      <VisuallyHidden>
        <p role="status">
          {typed && settled ? (total === 1 ? '1 result' : `${String(total)} results`) : ''}
        </p>
      </VisuallyHidden>
    </div>
  );
}
