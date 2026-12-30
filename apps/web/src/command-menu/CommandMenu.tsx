// The command menu (command-menu.md, SPEC-005 §4): the ARIA combobox pattern over a listbox of
// sections, nested pages with a breadcrumb, a context chip, and the §4 keyboard table.
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { Dialog, Kbd, VisuallyHidden, ariaKeyShortcuts, usePlatform } from '@surface/ui';
import { useSearch } from '../search/current.js';
import { searchPath } from '../features/search/search-url.js';
import { EntityRow } from './EntityRow.js';
import type { Frecency } from './frecency.js';
import {
  GLOBAL_TARGET,
  SECTION_LABELS,
  type Command,
  type CommandContext,
  type CommandSource,
  type CommandTarget,
} from './model.js';
import { collect, isOffered, rankCommands, rankPageItems } from './ranking.js';
import { COMMAND_ERROR, runSafely } from './command-run.js';
import { MODES, type Mode } from './modes.js';
import { recordCommand } from './record-command.js';
import { MENU_SEARCH, MODE_SEARCH, menuRows } from './search-rows.js';
import { withIssueFastPath } from './sources/navigation.js';
import { useReactive } from './reactive.js';
import {
  activeIndex,
  execute,
  initialState,
  keyToAction,
  optionHandlers,
  optionsOf,
  reduce,
  revokedDepth,
  toRows,
  type Effect,
  type Frame,
  type Row,
} from './state.js';
import styles from './CommandMenu.module.css';

/** command-menu.md §5: the list is virtualised above 50 rows. */
export const VIRTUALIZE_ABOVE = 50;
const OVERSCAN = 8;
const FALLBACK_ROW_HEIGHT = 32;

export const PERF = {
  openStart: 'command-menu:open-start',
  open: 'command-menu:open',
  filter: 'command-menu:filter',
} as const;

export type CommandMenuProps = {
  open: boolean;
  onClose: () => void;
  sources: readonly CommandSource[];
  /** Builds the context; called inside the reactive computation, so its reads are tracked. */
  context: (target: CommandTarget) => CommandContext;
  target: CommandTarget;
  frecency: Frecency;
  /** Open straight on a page ("Open team…" from O T). */
  initialPage?: (ctx: CommandContext) => Omit<Frame, 'query'> | undefined;
  /** The user went back from a page the menu opened on (Backspace). */
  onPageBack?: () => void;
  /** Open in a prefix mode (`O` `I`, `O` `U`). */
  initialMode?: Mode;
};

export function CommandMenu({ open, onClose, ...props }: CommandMenuProps) {
  // The command chosen with Enter. It runs as the menu starts to close, once focus is back where it
  // was (§3.4; the exit animation does not delay it), so a dialog it opens returns focus there, and focus it moves is not taken back.
  const pending = useRef<Effect | null>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      onClosed={() => {
        const effect = pending.current;
        pending.current = null;
        if (effect !== null) runSafely(effect);
      }}
      title="Command menu"
      variant="command"
    >
      {/* Mounted with the dialog content, so it stays while the dialog fades out. */}
      <MenuBody
        {...props}
        onDismiss={onClose}
        onRun={(effect) => {
          pending.current = effect;
          onClose();
        }}
      />
    </Dialog>
  );
}

/** The rows to render when virtualised: those in view, plus OVERSCAN either side. */
export function visibleRange(view: {
  scrollTop: number;
  viewport: number;
  rowHeight: number;
  count: number;
}): { first: number; last: number } {
  const height = Math.max(1, view.rowHeight);
  const first = Math.max(0, Math.floor(view.scrollTop / height) - OVERSCAN);
  const last = Math.min(
    view.count,
    Math.ceil((view.scrollTop + view.viewport) / height) + OVERSCAN,
  );
  return { first, last: Math.max(first, last) };
}

/** Same rows and revoked depth: nothing the view shows changed (rows are rebuilt each run). */
function sameResult(
  a: { rows: readonly Row[]; revoked: number },
  b: { rows: readonly Row[]; revoked: number },
): boolean {
  return (
    a.revoked === b.revoked &&
    a.rows.length === b.rows.length &&
    a.rows.every((row, i) => row.id === b.rows[i]?.id)
  );
}

const SEARCH_ID = 'action:search';

/** "Search for …": the Search page with what is typed (SPEC-023 §3.1 item 7). */
const searchFor = (query: string): Command => ({
  id: SEARCH_ID,
  title: `Search for “${query.trim()}”`,
  section: 'search',
  shortcuts: ['Mod+/'],
  run: (ctx) => ctx.navigate?.(searchPath(query)),
});

function Highlight({ text, indices }: { text: string; indices: readonly number[] }) {
  if (indices.length === 0) return <>{text}</>;
  const marked = new Set(indices);
  const parts: ReactNode[] = [];
  let run = '';
  let runMarked = false;
  const flush = (i: number) => {
    if (run === '') return;
    parts.push(
      runMarked ? (
        <mark key={i} className={styles.match}>
          {run}
        </mark>
      ) : (
        run
      ),
    );
    run = '';
  };
  [...text].forEach((char, i) => {
    const isMarked = marked.has(i);
    if (isMarked !== runMarked) {
      flush(i);
      runMarked = isMarked;
    }
    run += char;
  });
  flush(text.length);
  return <>{parts}</>;
}

function MenuBody({
  sources,
  context,
  target,
  frecency,
  initialPage,
  onPageBack,
  initialMode,
  onRun,
  onDismiss,
}: Omit<CommandMenuProps, 'open' | 'onClose'> & {
  onRun: (effect: Effect) => void;
  /** Closes without running anything: a component page has already done its work (§3.5). */
  onDismiss: () => void;
}) {
  const platform = usePlatform();
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const [state, dispatch] = useReducer(reduce, undefined, () => {
    const page = initialPage?.(context(target));
    return initialState({
      chip: target.kind !== 'global',
      ...(initialMode ? { mode: initialMode } : {}),
      ...(page ? { page: { ...page, query: '' } } : {}),
    });
  });
  const searching = state.pages.length === 0;
  const found = useSearch(
    searching ? state.query : '',
    state.mode === null ? MENU_SEARCH : MODE_SEARCH,
  );
  const compute = useCallback(() => {
    const start = performance.now();
    // Backspace on the chip makes commands apply globally (command-menu.md §1).
    const ctx = context(state.chip ? target : GLOBAL_TARGET);
    const page = state.pages.at(-1)?.page;
    let rows: Row[];
    if (page) {
      rows = toRows(rankPageItems(page, state.query));
    } else {
      const commands = collect(sources, ctx);
      const userId = ctx.actor?.userId ?? null;
      const ranked =
        state.mode === null
          ? withIssueFastPath(rankCommands(commands, state.query, ctx, frecency), state.query, ctx)
          : [];
      const teams = ctx.teams();
      const onScreen = /^\/team\/([^/]+)/.exec(ctx.route)?.[1]?.toLowerCase();
      rows = menuRows({
        commands: ranked,
        offered: (id) => commands.find((c) => c.id === id && isOffered(c, ctx)),
        query: state.query,
        mode: state.mode,
        entities:
          ctx.store === null
            ? null
            : {
                pool: ctx.store.pool,
                labelTeamKey: (teams.find((t) => t.key.toLowerCase() === onScreen) ?? teams[0])
                  ?.key,
              },
        userId,
        result: found.result,
        building: found.incomplete,
        unavailable: found.unavailable,
        ...(ctx.navigate ? { search: searchFor(state.query) } : {}),
      });
    }
    // Read inside the reaction, so a role change closes a page it no longer allows (E4).
    const revoked = revokedDepth(state.pages, ctx);
    // AC-9. The reaction's tracking run repeats the same ranking, so either run is representative.
    performance.clearMeasures(PERF.filter);
    performance.measure(PERF.filter, { start, end: performance.now() });
    return { rows, ctx, revoked };
  }, [
    context,
    target,
    state.chip,
    state.mode,
    state.pages,
    state.query,
    sources,
    frecency,
    found.result,
    found.incomplete,
    found.unavailable,
  ]);
  const { rows, ctx, revoked } = useReactive(compute, sameResult);
  const options = optionsOf(rows);
  const active = activeIndex(state, options);
  const activeRow = options[active];
  const optionId = (row: Row) => `${listId}-${row.id}`;
  const sectionId = (section: string) => `${listId}-section-${section}`;

  const revokedTitle = state.pages[revoked]?.command.title;
  useEffect(() => {
    if (revokedTitle === undefined) return;
    dispatch({
      type: 'revoke',
      depth: revoked,
      message: `${revokedTitle} isn't available anymore.`,
    });
  }, [revoked, revokedTitle]);

  useEffect(() => {
    if (performance.getEntriesByName(PERF.openStart).length === 0) return;
    performance.clearMeasures(PERF.open);
    performance.measure(PERF.open, PERF.openStart);
    performance.clearMarks(PERF.openStart);
  }, []);

  /** Runs `row`: the selected option for a key, the clicked one for a click. */
  const perform = (row: Row | undefined, keepOpen: boolean) => {
    const execution = execute(row, keepOpen, ctx);
    switch (execution.kind) {
      case 'none':
        return;
      case 'failed':
        dispatch({ type: 'error', message: COMMAND_ERROR });
        return;
      case 'push':
        frecency.record(execution.record);
        recordCommand(ctx.store, execution.record);
        dispatch({ type: 'push', frame: execution.frame });
        return;
      case 'run':
        if (execution.record !== null) {
          frecency.record(execution.record);
          recordCommand(ctx.store, execution.record);
        }
        if (execution.keepOpen) attempt(execution.effect);
        else onRun(execution.effect);
    }
  };

  /** Mod+Enter: run and stay open; a failure shows in the menu (a toast would wait for it). */
  const attempt = (effect: Effect) => {
    dispatch({ type: 'error', message: null });
    try {
      const result = effect();
      if (result instanceof Promise) {
        result.catch(() => dispatch({ type: 'error', message: COMMAND_ERROR }));
      }
    } catch {
      dispatch({ type: 'error', message: COMMAND_ERROR });
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const mod = platform === 'mac' ? 'meta' : 'ctrl';
    // `Mod+/` searches for what is typed; the global help keeps it while the menu is closed
    // (SPEC-023 §3.1 item 7).
    const modHeld = mod === 'meta' ? event.metaKey : event.ctrlKey;
    if (modHeld && event.key === '/') {
      const search = options.find((row) => row.id === SEARCH_ID);
      if (search !== undefined) {
        event.preventDefault();
        event.stopPropagation();
        perform(search, false);
        return;
      }
    }
    const result = keyToAction(event.nativeEvent, state, rows, mod);
    if (result.kind === 'none') return;
    event.preventDefault();
    if (result.kind === 'run') perform(activeRow, result.keepOpen);
    else dispatch(result.action);
  };

  // Virtualisation (§5): rows share one height, measured from the first rendered row.
  const [scrollTop, setScrollTop] = useState(0);
  const [rowHeight, setRowHeight] = useState(FALLBACK_ROW_HEIGHT);
  const [viewport, setViewport] = useState(0);
  // The list's top padding: rows start below it.
  const [inset, setInset] = useState(0);
  const windowed = rows.length > VIRTUALIZE_ABOVE;
  useLayoutEffect(() => {
    const list = listRef.current;
    const first = list?.querySelector<HTMLElement>('[data-row]');
    if (first && first.offsetHeight > 0) setRowHeight(first.offsetHeight);
    if (list) {
      setViewport(list.clientHeight);
      setInset(Number.parseFloat(getComputedStyle(list).paddingTop) || 0);
    }
  }, [windowed]);
  const activeRowIndex = activeRow ? rows.indexOf(activeRow) : -1;
  // Keep the active option in view, and so in the DOM for aria-activedescendant.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || activeRowIndex < 0) return;
    // The first option also brings its section header (and the padding) into view.
    const top = activeRowIndex <= 1 ? 0 : inset + activeRowIndex * rowHeight;
    const bottom = inset + (activeRowIndex + 1) * rowHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight)
      list.scrollTop = bottom - list.clientHeight;
  }, [activeRowIndex, rowHeight, inset]);
  const { first, last } = windowed
    ? visibleRange({
        scrollTop: Math.max(0, scrollTop - inset),
        viewport: viewport || rowHeight * 12,
        rowHeight,
        count: rows.length,
      })
    : { first: 0, last: rows.length };

  const page = state.pages.at(-1);
  const bodyPage = page?.page.body;
  // The search text of a component page (it owns the field), for the footer's number-key hint.
  const [pageQuery, setPageQuery] = useState('');
  const chipLabel =
    page?.page.chip ?? (state.chip && target.kind !== 'global' ? target.label : null);
  // An empty list says nothing while the answer, or the index, is still on its way.
  const waiting =
    ctx.store !== null &&
    state.query.trim() !== '' &&
    state.pages.length === 0 &&
    (found.pending || found.incomplete);
  const resultsLabel =
    waiting && options.length === 0
      ? ''
      : options.length === 0
        ? 'No results'
        : options.length === 1
          ? '1 result'
          : `${options.length} results`;
  const optionIndex = new Map(options.map((row, i) => [row, i]));
  const sections = rows.flatMap((row) => (row.kind === 'header' ? [row.section] : []));

  return (
    <div className={styles.root}>
      <div className={styles.head} data-bare={bodyPage === undefined ? undefined : ''}>
        {(chipLabel !== null || state.mode !== null || state.pages.length > 0) && (
          <div className={styles.trail}>
            {chipLabel !== null && <span className={styles.chip}>{chipLabel}</span>}
            {state.mode !== null && <span className={styles.chip}>{MODES[state.mode].chip}</span>}
            {state.pages.map((frame, i) => (
              <span key={i} className={styles.crumb}>
                {(i > 0 || chipLabel !== null) && <span aria-hidden="true">›</span>}
                {frame.page.title}
              </span>
            ))}
          </div>
        )}
        {bodyPage === undefined && (
          <input
            className={styles.input}
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeRow ? optionId(activeRow) : undefined}
            aria-label={page ? page.page.title : 'Command menu'}
            placeholder={
              page?.page.placeholder ??
              (state.mode === null ? 'Type a command or search…' : MODES[state.mode].hint)
            }
            value={state.query}
            onChange={(event) => dispatch({ type: 'query', query: event.target.value })}
            onKeyDown={onKeyDown}
            autoComplete="off"
            spellCheck={false}
          />
        )}
      </div>
      {bodyPage !== undefined && (
        // The Property picker, as in the anchored popover (command-menu.md §3.5): one component.
        <div className={styles.picker}>
          {bodyPage({
            close: onDismiss,
            back: () => {
              setPageQuery('');
              dispatch({ type: 'back' });
              onPageBack?.();
            },
            query: setPageQuery,
          })}
        </div>
      )}
      <div
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label={page ? page.page.title : 'Commands'}
        className={styles.list}
        hidden={bodyPage !== undefined}
        onScroll={windowed ? (event) => setScrollTop(event.currentTarget.scrollTop) : undefined}
      >
        {windowed && <div className={styles.spacer} style={{ height: first * rowHeight }} />}
        {(bodyPage === undefined ? rows.slice(first, last) : []).map((row) => {
          if (row.kind === 'header') {
            return (
              <div
                key={row.id}
                role="presentation"
                aria-hidden="true"
                className={styles.header}
                data-row
              >
                {row.section === 'quick'
                  ? `Quick results for “${state.query.trim()}”`
                  : SECTION_LABELS[row.section]}
              </div>
            );
          }
          if (row.kind === 'note') {
            return (
              <div key={row.id} role="presentation" className={styles.header} data-row>
                {row.text}
              </div>
            );
          }
          const index = optionIndex.get(row) ?? -1;
          const selected = index === active;
          if (row.kind === 'entity') {
            const handlers = optionHandlers(row, index, selected, { dispatch, perform });
            return (
              <div
                key={row.id}
                id={optionId(row)}
                role="option"
                aria-selected={selected}
                aria-setsize={options.length}
                aria-posinset={index + 1}
                aria-describedby={sectionId(row.section)}
                className={styles.option}
                data-row
                onMouseMove={handlers.onMouseMove}
                onMouseDown={(event) => event.preventDefault()}
                onClick={handlers.onClick}
              >
                <EntityRow entity={row.entity} />
              </div>
            );
          }
          const title = row.kind === 'command' ? row.entry.command.title : row.entry.item.title;
          const shortcuts = row.kind === 'command' ? (row.entry.command.shortcuts ?? []) : [];
          const single = shortcuts.find((keys) => typeof keys === 'string');
          const hue = row.kind === 'item' ? row.entry.item.hue : undefined;
          const handlers = optionHandlers(row, index, selected, { dispatch, perform });
          return (
            <div
              key={row.id}
              id={optionId(row)}
              role="option"
              aria-selected={selected}
              aria-setsize={options.length}
              aria-posinset={index + 1}
              // The section is announced with each option: its header may be virtualised away.
              aria-describedby={row.kind === 'command' ? sectionId(row.entry.section) : undefined}
              aria-keyshortcuts={
                single === undefined ? undefined : ariaKeyShortcuts(single, platform)
              }
              className={styles.option}
              data-row
              onMouseMove={handlers.onMouseMove}
              onMouseDown={(event) => event.preventDefault()}
              onClick={handlers.onClick}
            >
              {hue !== undefined && (
                <span
                  className={styles.dot}
                  style={{ background: `var(--label-${hue})` }}
                  aria-hidden="true"
                />
              )}
              <span className={styles.title}>
                <Highlight text={title} indices={row.entry.indices} />
              </span>
              {shortcuts.length > 0 && (
                <span className={styles.keys} aria-hidden="true">
                  {shortcuts.map((keys, i) => (
                    <Kbd key={i} keys={keys} />
                  ))}
                </span>
              )}
            </div>
          );
        })}
        {windowed && (
          <div className={styles.spacer} style={{ height: (rows.length - last) * rowHeight }} />
        )}
      </div>
      {/* Outside the listbox, which may own options only (axe aria-required-children). */}
      {bodyPage === undefined &&
        !waiting &&
        !(found.unavailable && state.query !== '') &&
        options.every((row) => row.id === SEARCH_ID) && (
          <p className={styles.empty}>
            {page && state.query === '' && page.page.empty
              ? page.page.empty
              : state.mode !== null && state.query === ''
                ? MODES[state.mode].hint
                : 'No results found'}
          </p>
        )}
      {state.error !== null && (
        <p role="alert" className={styles.error}>
          {state.error}
        </p>
      )}
      <VisuallyHidden>
        {bodyPage === undefined && <p role="status">{resultsLabel}</p>}
        {sections.map((section) => (
          <span key={section} id={sectionId(section)}>
            {SECTION_LABELS[section]}
          </span>
        ))}
      </VisuallyHidden>
      <div className={styles.footer} aria-hidden="true">
        <span>
          <Kbd keys="ArrowUp" />
          <Kbd keys="ArrowDown" /> navigate
        </span>
        <span>
          <Kbd keys="Enter" /> select
        </span>
        {bodyPage !== undefined && page?.page.quickKeys !== undefined && pageQuery === '' && (
          <span>
            <Kbd keys={page.page.quickKeys[0]} /> to <Kbd keys={page.page.quickKeys[1]} /> pick
          </span>
        )}
        {state.pages.length > 0 && (
          <span>
            <Kbd keys="Backspace" /> back
          </span>
        )}
        <span>
          <Kbd keys="Esc" /> close
        </span>
      </div>
    </div>
  );
}
