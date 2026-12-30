// `/search` (SPEC-023 §3.2; PLAN-023 S16 to S19): the field in the header row, result tabs as
// pills with Filter and Display options, the results, and recents while the field is empty. The
// query, the filters and Include archived are in the address (`replaceState`, so typing adds no
// history). Local results show at once; the server's list replaces them (`search-server.ts`).
import {
  resolveRelativeValues,
  SEARCH_TIERS,
  searchBucket,
  urlFilterFor,
  type Filter,
} from '@surface/domain';
import { Issue } from '@surface/domain/model';
import { Button, EmptyState, IconButton, Menu, VisuallyHidden } from '@surface/ui';
import { useLocation, useRouter } from '@tanstack/react-router';
import { Menu as MenuIcon, Search, SlidersHorizontal } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { entityOf, recentsOf, type Entity } from '../../command-menu/entity.js';
import { useSearch } from '../../search/current.js';
import { addRecentSearch, readRecentSearches } from '../../search/recent-searches.js';
import type { SearchKind, SearchOptions } from '../../search/types.js';
import { useLayoutMode, useShell } from '../../shell/ShellContext.js';
import { usePageTitle } from '../../shell/usePageTitle.js';
import { useFilterControls } from '../filters/FilterBarHost.js';
import { applyFilterPasses } from '../filters/filter-eval.js';
import { useFilterBar } from '../filters/filter-state.js';
import { useFilterLookups } from '../filters/use-filter-lookups.js';
import { useFilterUrl, useLinkFilter, useRelativeClock } from '../filters/use-filter-url.js';
import { useNarrow } from '../filters/use-narrow.js';
import { cycleWordFacts, issueFilterRow, planningFilterFacts } from '../planning/planning-data.js';
import {
  ORDER_LABELS,
  readSearchDisplay,
  saveSearchDisplay,
  type SearchDisplay,
} from './display-preferences.js';
import { mergeServerResults, serverRow, type ResultRank, type ResultRow } from './search-rows.js';
import { SERVER_MAX } from './search-server.js';
import { readSearchQuery, writeSearchQuery } from './search-url.js';
import { SearchResults } from './SearchResults.js';
import { useServerSearch } from './use-server-search.js';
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
  readonly hits: readonly ResultRow[];
}

/** A local issue row's place among the server's (§3.4): its title is what the index matched. */
function rankOf(entity: Entity, createdAt: string | undefined): { rank?: ResultRank } {
  const { visual } = entity;
  if (visual.type !== 'issue' || createdAt === undefined) return {};
  return {
    rank: {
      identifier: visual.identifier,
      bucket: searchBucket({ statusCategory: visual.status.category, archived: visual.archived }),
      tier: SEARCH_TIERS.title,
      updatedAt: visual.updatedAt,
      createdAt,
    },
  };
}

export function SearchPage() {
  usePageTitle('Search');
  const app = useApp();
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
  // Counts navigations that changed the query from outside, which take focus to the field.
  const [arrived, setArrived] = useState(0);
  if (seen !== href) {
    setSeen(href);
    const q = readSearchQuery(history.location.search).q;
    if (q !== query) {
      setQuery(q);
      setArrived(arrived + 1);
    }
  }
  const [tab, setTab] = useState<Tab>('all');
  const [limit, setLimit] = useState(PAGE);
  const inputRef = useRef<HTMLInputElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  /** Where the `@` that opened the filter menu is, until its value is picked. */
  const atRef = useRef<number | null>(null);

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
  }, [arrived]);

  // ---- Filters (§3.2 item 6): the list pages' bar, over both steps ----
  const lookups = useFilterLookups();
  const teamKeys = lookups.teams.map((team) => team.id).join();
  const teamIds = useMemo(() => (teamKeys === '' ? [] : teamKeys.split(',')), [teamKeys]);
  const linked = useLinkFilter();
  const filterBar = useFilterBar({ initial: linked, me: lookups.me, lookups, teamIds });
  useFilterUrl(filterBar.chips, undefined);
  useRelativeClock(filterBar.chips.length > 0, filterBar.refresh);
  const { chips, passes } = filterBar;
  const unreadable = passes?.kind === 'error';
  // The local step's snapshot of "now": the request never carries a relative value.
  const snapshot = passes?.kind === 'ok' ? passes.ctx : undefined;
  const serverFilter = useMemo((): Filter | undefined => {
    const filter = snapshot === undefined ? undefined : urlFilterFor(chips, undefined);
    return filter === undefined || snapshot === undefined
      ? undefined
      : resolveRelativeValues(filter, snapshot);
  }, [chips, snapshot]);

  const filtering = chips.length > 0;
  const options = useMemo<SearchOptions>(
    () => ({
      // Filters run after the index, so it is asked for everything it may hold back.
      limits: { issue: filtering ? SERVER_MAX : limit, project: PAGE },
      order: display.order,
      includeArchived: display.includeArchived,
    }),
    [limit, display, filtering],
  );
  const found = useSearch(query, options);
  const typed = query.trim() !== '';
  const online = useObserved(useCallback(() => app.online(), [app]));
  const store = app.readyStore;
  const asked = query.trim();
  const {
    state: server,
    loadMore,
    retry,
  } = useServerSearch(
    typed && !unreadable && tab !== 'projects'
      ? {
          query: asked,
          includeArchived: display.includeArchived,
          orderBy: display.order,
          ...(serverFilter === undefined ? {} : { filter: serverFilter }),
        }
      : undefined,
    online,
    store,
    JSON.stringify([asked, display.includeArchived, display.order, urlFilterFor(chips, undefined)]),
  );

  const view = useObserved(
    useCallback(() => {
      const ready = app.readyStore;
      const userId = app.session?.userId ?? null;
      const empty = { issues: [], projects: [], recent: [], userId, server: [] };
      if (ready === null) return empty;
      const { pool } = ready;
      const context = { pool, labelTeamKey: undefined };
      const rows = (kind: SearchKind): ResultRow[] =>
        found.result.matches[kind].flatMap((match) => {
          const entity = entityOf(context, kind, match.id, match.ranges);
          if (entity === undefined) return [];
          const issue = kind === 'issue' ? pool.get(Issue, match.id) : undefined;
          return [{ ...entity, held: true, ...rankOf(entity, issue?.createdAt) }];
        });
      let issues = rows('issue');
      if (passes !== undefined) {
        const held = issues.flatMap((row) => pool.get(Issue, row.id) ?? []);
        const facts = planningFilterFacts(pool);
        const statuses = new Map(lookups.statuses.map((s) => [s.id, s.category]));
        const outcome = applyFilterPasses(
          held.map((issue) => issueFilterRow(issue, facts)),
          passes,
          (id) => statuses.get(id),
          cycleWordFacts(pool),
        );
        const kept = new Set(outcome.ok ? outcome.rows.map((row) => row.issue.id) : []);
        issues = issues.filter((row) => kept.has(row.id));
      }
      return {
        issues,
        projects: rows('project'),
        recent:
          userId === null
            ? []
            : recentsOf(context, userId)
                .items.filter((item) => item.kind === 'issue')
                .map((item) => ({ ...item, held: true })),
        userId,
        server:
          server.status === 'ready'
            ? server.hits.flatMap((hit) => serverRow(context, hit) ?? [])
            : [],
      };
    }, [app, found.result, passes, lookups.statuses, server]),
  );
  const answered = server.status === 'ready';
  const issues = useMemo(() => {
    if (!answered) return view.issues;
    // E42: a change the server hasn't confirmed yet is one it can't have searched.
    const pending = JSON.stringify(app.readyStore?.pending.map((p) => p.input) ?? []);
    return mergeServerResults(view.issues, view.server, (id) => pending.includes(id), {
      query: asked,
      order: display.order,
    });
  }, [answered, view, app, asked, display.order]);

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
  // Read per render: the list changes only by opening a result, which leaves the page.
  const searches = !typed && view.userId !== null ? readRecentSearches(view.userId) : [];
  // The count is the server's, and unknown once rows of a team that left have gone (E5).
  const total =
    server.status === 'ready' && view.server.length === server.hits.length
      ? server.total
      : undefined;
  const totalText =
    total === undefined || !typed || tab === 'projects'
      ? ''
      : server.status === 'ready' && server.capped
        ? `${String(SERVER_MAX)}+ results`
        : total === 1
          ? '1 result'
          : `${String(total)} results`;
  const settled =
    server.status !== 'waiting' && !found.pending && !found.incomplete && !found.unavailable;
  const local = server.status !== 'ready';
  const notice =
    !typed || tab === 'projects'
      ? undefined
      : server.status === 'error'
        ? server.message
        : server.status === 'offline'
          ? 'You’re offline. Showing issues on this device.'
          : unreadable
            ? 'A filter can’t be read. Remove it to see results.'
            : undefined;
  const filter = useFilterControls({
    bar: filterBar,
    lookups,
    teamIds,
    count: answered ? (total ?? issues.length) : issues.length,
    narrow: useNarrow(),
  });
  // The `@` quick filter (§3.2 item 6): once its value is picked, the `@` leaves the query.
  const chipCount = chips.length;
  const seenChips = useRef(chipCount);
  useEffect(() => {
    const added = chipCount > seenChips.current;
    seenChips.current = chipCount;
    const at = atRef.current;
    if (at === null || !added || query[at] !== '@') return;
    atRef.current = null;
    type((query.slice(0, at) + query.slice(at + 1)).trimEnd());
    window.setTimeout(() => inputRef.current?.focus(), 0);
  });

  const firstRow = () => pageRef.current?.querySelector<HTMLElement>('[data-result]');
  const onFieldKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      firstRow()?.focus();
    } else if (event.key === 'Escape') {
      // The page never goes back on Esc (§3.2 item 12).
      event.preventDefault();
      event.stopPropagation();
      if (query !== '') type('');
    }
  };
  const onType = (event: ChangeEvent<HTMLInputElement>) => {
    const next = event.target.value;
    const at = (event.target.selectionStart ?? next.length) - 1;
    type(next);
    atRef.current = null;
    // `@` at the start of a word opens the filter menu; inside one it is text (E41).
    if (next.length === query.length + 1 && next[at] === '@' && /^\s?$/.test(next.charAt(at - 1))) {
      atRef.current = at;
      filter.open();
    }
  };

  return (
    <div className={styles.page} ref={pageRef}>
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
          onChange={onType}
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
        <div className={styles.tools}>
          {totalText !== '' && <span className={styles.total}>{totalText}</span>}
          {filter.button}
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
      </div>
      {filter.bar}
      {notice !== undefined && (
        <div className={styles.notice}>
          <span>{notice}</span>
          {server.status === 'error' && (
            <Button variant="secondary" size="sm" onClick={retry}>
              Try again
            </Button>
          )}
        </div>
      )}
      <SearchResults
        resetKey={JSON.stringify([asked, tab, chips])}
        sections={shown}
        searches={searches}
        onSearch={(text) => {
          type(text);
          inputRef.current?.focus();
        }}
        onOpen={() => {
          if (typed && view.userId !== null) addRecentSearch(view.userId, query);
        }}
        onLeave={() => inputRef.current?.focus()}
        onEnd={loadMore}
        moreNotLoaded={
          server.status === 'ready'
            ? server.hasMore || server.capped
            : typed && found.result.issueTotal > limit
        }
      >
        {typed && tab !== 'projects' && local && found.result.issueTotal > limit && !filtering && (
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
        {server.status === 'ready' && server.hasMore && (
          <div className={styles.more}>
            <Button variant="ghost" loading={server.loadingMore} onClick={loadMore}>
              Show more issues
            </Button>
          </div>
        )}
        {server.status === 'ready' && server.capped && !server.hasMore && (
          <p className={styles.note}>
            Showing the first {SERVER_MAX} results. Add words or filters to narrow them.
          </p>
        )}
        {typed && server.status === 'waiting' && count === 0 && (
          <p className={styles.note}>Searching…</p>
        )}
        {typed && settled && count === 0 && (
          <div className={styles.empty}>
            <EmptyState
              icon={<Search />}
              title={`No results for “${query.trim()}”`}
              {...(filtering
                ? {
                    action: (
                      <Button variant="secondary" onClick={filterBar.removeAll}>
                        Remove all filters
                      </Button>
                    ),
                  }
                : {})}
            />
          </div>
        )}
        {typed && found.incomplete && local && (
          <p className={styles.note}>Indexing issues… Some results may be missing.</p>
        )}
        {typed && found.unavailable && local && (
          <p className={styles.note}>Search is unavailable. Reload the page to try again.</p>
        )}
        {!typed && searches.length === 0 && view.recent.length === 0 && (
          <div className={styles.empty}>
            <EmptyState
              icon={<Search />}
              title="Search"
              description="Find issues and projects by identifier, title, description or comment."
            />
          </div>
        )}
      </SearchResults>
      <VisuallyHidden>
        <p role="status">
          {!typed || !settled
            ? ''
            : totalText !== ''
              ? totalText
              : count === 0
                ? 'No results'
                : local
                  ? 'Showing issues on this device'
                  : ''}
        </p>
      </VisuallyHidden>
    </div>
  );
}
