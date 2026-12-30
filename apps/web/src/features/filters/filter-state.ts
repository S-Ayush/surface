// The filter bar's state (SPEC-021 §3.2, §3.3 item 4): the chips, the passes `useIssueRows` runs,
// and what each change announces and where focus goes. The pure functions are the tested part; the
// hook only holds them in React state. PLAN-021 S14 adds the URL and the minute tick on top: it
// reads `chips`, writes them with `setChips`, and calls `refresh` when the clock moves.
import {
  expandCycleWords,
  FilterError,
  ISSUE_FILTER_FIELDS,
  chipsFromFilter,
  nodeFromChip,
  resolveFilter,
  urlFilterFor,
  viewParts,
  type Chip,
  type Filter,
  type FilterContext,
} from '@surface/domain';
import { useCallback, useMemo, useState } from 'react';
import type { FilterPasses } from './filter-eval.js';
import { chipText, type FilterLookups } from './filter-values.js';

// ---- Unfinished chips ---------------------------------------------------------------------

/**
 * Whether a chip can be written as a Filter node. S1 leaves a chip with no value out of a filter,
 * so a half-built chip would make a bar match every issue and be saved without it.
 *
 * DECIDED for now (the user, 2026-12-01; SPEC-021 §3.2 item 10; Linear not checked): only finished
 * filters appear, and clearing the last value removes the chip. An unfinished chip never exists.
 * This is the one place that rule lives (`settleChips`); every function below goes through it, so a
 * bar's state, a saved view and a shared link never differ. To allow unfinished chips later, change
 * `isFinished` and give the bar an "incomplete" state; nothing else reads the rule.
 */
export function isFinished(chip: Chip): boolean {
  return nodeFromChip(chip) !== undefined;
}

/** The chips that can be written: an unfinished chip is dropped (see `isFinished`). */
export function settleChips(chips: readonly Chip[]): Chip[] {
  return chips.filter(isFinished);
}

/** Adds a chip at the end. `undefined` (nothing picked) or an unfinished chip adds nothing. */
export function addChip(chips: readonly Chip[], chip: Chip | undefined): Chip[] {
  return settleChips(chip === undefined ? chips : [...chips, chip]);
}

/** Replaces a chip; `undefined` or an unfinished chip removes it (the picker applied no value). */
export function replaceChip(chips: readonly Chip[], index: number, chip: Chip | undefined): Chip[] {
  if (index < 0 || index >= chips.length) return [...chips];
  if (chip === undefined || !isFinished(chip)) return removeChip(chips, index);
  return chips.map((held, i) => (i === index ? chip : held));
}

export function removeChip(chips: readonly Chip[], index: number): Chip[] {
  return chips.filter((_, i) => i !== index);
}

// ---- What the page evaluates ---------------------------------------------------------------

/** Indices of the chips `resolveFilter` refuses (§3.2 item 9): they get the error state. */
export function unreadableChips(chips: readonly Chip[], ctx: FilterContext): ReadonlySet<number> {
  const bad = new Set<number>();
  chips.forEach((chip, index) => {
    const node = nodeFromChip(chip);
    if (node === undefined) return;
    try {
      // A cycle word is well formed whatever the cycles are: it becomes an id when rows are read.
      resolveFilter(expandCycleWords(node, []), ISSUE_FILTER_FIELDS, ctx);
    } catch (error) {
      if (error instanceof FilterError) bad.add(index);
      else throw error;
    }
  });
  return bad;
}

/**
 * The passes for the list. `urlFilterFor(chips, saved)` goes to `viewParts`, never
 * `filterFromChips(chips)`: with a saved filter, `undefined` means "the saved filter", so removing
 * every chip would bring it back (E51). `undefined` here means nothing filters: the M1 list.
 * Any unreadable chip makes the whole result an error: the list shows the error state, never every
 * issue.
 */
export function buildPasses(input: {
  readonly builtIn?: Filter | undefined;
  readonly saved?: Filter | undefined;
  readonly chips: readonly Chip[];
  readonly ctx: FilterContext;
  readonly window?: Filter | undefined;
}): FilterPasses | undefined {
  const parts = viewParts(input.builtIn, input.saved, urlFilterFor(input.chips, input.saved));
  if (parts.length === 0 && input.window === undefined) return undefined;
  if (unreadableChips(input.chips, input.ctx).size > 0) return { kind: 'error' };
  return {
    kind: 'ok',
    parts,
    ctx: input.ctx,
    ...(input.window === undefined ? {} : { window: input.window }),
  };
}

// ---- Focus and announcements ---------------------------------------------------------------

/** Where focus goes after a chip is removed: the chip that took its place, else the one before it. */
export type FocusIntent =
  { readonly kind: 'chip'; readonly index: number } | { readonly kind: 'button' };

/**
 * After removing the chip at `index` from `before` chips: the chip now at that index (a middle or
 * first chip), else the last one (the last chip), else the Filter button (the only chip).
 */
export function focusAfterRemove(index: number, before: number): FocusIntent {
  const remaining = before - 1;
  if (remaining <= 0) return { kind: 'button' };
  return { kind: 'chip', index: Math.min(index, remaining - 1) };
}

export const chipName = (chip: Chip, lookups: FilterLookups, teamIds: readonly string[]): string =>
  chipText(chip, lookups, teamIds).name;

/** "12 issues", "1 issue", "No issues" for a count announcement. */
export function issueCountText(count: number): string {
  if (count === 0) return 'No issues';
  return count === 1 ? '1 issue' : `${count.toLocaleString('en')} issues`;
}

/** The sentences of §7.4: "Filter added: Assignee is Ada. 12 issues." */
export const announcements = {
  added: (name: string, count: number) => `Filter added: ${name}. ${issueCountText(count)}.`,
  changed: (name: string, count: number) => `Filter changed: ${name}. ${issueCountText(count)}.`,
  removed: (name: string, count: number) => `Filter removed: ${name}. ${issueCountText(count)}.`,
  removedAll: (count: number) => `All filters removed. ${issueCountText(count)}.`,
  advanced: (count: number) => `Advanced filter applied. ${issueCountText(count)}.`,
};

export type FilterChange =
  | { readonly kind: 'added' | 'changed' | 'removed'; readonly name: string }
  | { readonly kind: 'removedAll' }
  | { readonly kind: 'advanced' };

/** The announcement for a change, once the list has settled on `count`. */
export function announcementFor(change: FilterChange, count: number): string {
  if (change.kind === 'removedAll') return announcements.removedAll(count);
  if (change.kind === 'advanced') return announcements.advanced(count);
  return announcements[change.kind](change.name, count);
}

// ---- The hook ------------------------------------------------------------------------------

const deviceZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

export interface FilterBarOptions {
  /** The page's built-in filter (Active, Backlog, a label page): never a chip. */
  readonly builtIn?: Filter | undefined;
  /**
   * A custom view's saved filter (PLAN-021 S16, S18); the bar starts with its chips. It is read
   * once, when the hook first renders: S14, S16 and S18 give the page a `key` that changes with
   * the view, so another view mounts a fresh bar. What happens when the saved view changes while
   * its page is open (someone edits it) is SPEC-021 E4: the page updates from the delta, and the
   * user's unsaved URL filter stays with Clear and Save ▾. S16 and S18 build that (the saved part
   * follows `saved`, the chips the user added stay); S13's team page has no saved view.
   */
  readonly saved?: Filter | undefined;
  /**
   * The filter of the link the page was opened with (S14). While present it replaces the saved
   * filter's chips, and the two are never ANDed (§3.3 item 4). Read once, like `saved`.
   */
  readonly initial?: Filter | undefined;
  readonly me: string | null;
  readonly lookups: FilterLookups;
  /** The teams the page shows: estimate names follow their scales (SPEC-021 §3.2 item 4). */
  readonly teamIds: readonly string[];
}

export interface FilterBarState {
  readonly chips: readonly Chip[];
  /** Chips the bar can't read, by index. */
  readonly unreadable: ReadonlySet<number>;
  /** `undefined` when nothing filters (the M1 list, untouched). */
  readonly passes: FilterPasses | undefined;
  /** The last change, until `settled` is called: the host announces it with the final count. */
  readonly change: FilterChange | undefined;
  /** Where focus goes once the bar has re-rendered, until `settled` is called. */
  readonly focus: FocusIntent | undefined;
  readonly add: (chip: Chip | undefined) => void;
  readonly replace: (index: number, chip: Chip | undefined) => void;
  readonly remove: (index: number) => void;
  /** "Remove all filters": every chip, the saved ones too (D32). */
  readonly removeAll: () => void;
  /** Replaces the whole list (S14: a link, S15: the builder). Settles it. */
  readonly setChips: (next: readonly Chip[]) => void;
  /** The Advanced filter builder's Apply: the whole list, announced (§7.4). */
  readonly applyAdvanced: (next: readonly Chip[]) => void;
  /** New `now` for relative dates (S14 calls it every minute and on focus). */
  readonly refresh: () => void;
  readonly settled: () => void;
}

export function useFilterBar(options: FilterBarOptions): FilterBarState {
  const { builtIn, saved, initial, me, lookups, teamIds } = options;
  const [chips, setChipList] = useState<readonly Chip[]>(() =>
    settleChips(chipsFromFilter(initial ?? saved)),
  );
  const [now, setNow] = useState(() => Date.now());
  const [change, setChange] = useState<FilterChange | undefined>(undefined);
  const [focus, setFocus] = useState<FocusIntent | undefined>(undefined);

  const ctx = useMemo<FilterContext>(() => ({ now, timeZone: deviceZone(), me }), [now, me]);
  const unreadable = useMemo(() => unreadableChips(chips, ctx), [chips, ctx]);
  const passes = useMemo(
    () => buildPasses({ builtIn, saved, chips, ctx }),
    [builtIn, saved, chips, ctx],
  );

  const commit = useCallback((next: readonly Chip[]) => {
    setChipList(settleChips(next));
    // A change is a fresh moment: relative dates are read again with the new chips.
    setNow(Date.now());
  }, []);

  // Someone else edited the saved view while it is open (SPEC-021 E4): a bar with no changes of
  // its own follows; a changed one keeps the user's chips, with Clear and Save.
  const savedText = JSON.stringify(saved ?? null);
  const [seen, setSeen] = useState({ text: savedText, filter: saved });
  if (seen.text !== savedText) {
    setSeen({ text: savedText, filter: saved });
    if (urlFilterFor(chips, seen.filter) === undefined) {
      setChipList(settleChips(chipsFromFilter(saved)));
    }
  }

  const add = useCallback(
    (chip: Chip | undefined) => {
      if (chip === undefined || !isFinished(chip)) return;
      commit(addChip(chips, chip));
      setChange({ kind: 'added', name: chipName(chip, lookups, teamIds) });
    },
    [chips, commit, lookups, teamIds],
  );

  const remove = useCallback(
    (index: number) => {
      const held = chips[index];
      if (held === undefined) return;
      commit(removeChip(chips, index));
      setChange({ kind: 'removed', name: chipName(held, lookups, teamIds) });
      setFocus(focusAfterRemove(index, chips.length));
    },
    [chips, commit, lookups, teamIds],
  );

  const replace = useCallback(
    (index: number, chip: Chip | undefined) => {
      if (chip === undefined || !isFinished(chip)) {
        remove(index);
        return;
      }
      commit(replaceChip(chips, index, chip));
      setChange({ kind: 'changed', name: chipName(chip, lookups, teamIds) });
    },
    [chips, commit, lookups, teamIds, remove],
  );

  const removeAll = useCallback(() => {
    if (chips.length === 0) return;
    commit([]);
    setChange({ kind: 'removedAll' });
    setFocus({ kind: 'button' });
  }, [chips.length, commit]);

  const setChips = useCallback((next: readonly Chip[]) => commit(next), [commit]);
  const applyAdvanced = useCallback(
    (next: readonly Chip[]) => {
      commit(next);
      setChange({ kind: 'advanced' });
    },
    [commit],
  );
  const refresh = useCallback(() => setNow(Date.now()), []);
  const settled = useCallback(() => {
    setChange(undefined);
    setFocus(undefined);
  }, []);

  return {
    chips,
    unreadable,
    passes,
    change,
    focus,
    add,
    replace,
    remove,
    removeAll,
    setChips,
    applyAdvanced,
    refresh,
    settled,
  };
}
