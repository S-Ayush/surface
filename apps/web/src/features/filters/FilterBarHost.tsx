// The filter bar of a list page (SPEC-021 §3.2, §3.9, §7.4): the Filter button with its menu, the
// chips with their pickers, the `filter-bar` key commands, and the announcements and focus that
// follow a change. `useFilterControls` returns the two nodes a page places: the button (the
// header, or PLAN-020's `ViewToolbar` `filter` slot) and the bar (under the header).
//
// Every command is registered once here (`useCommand`), so `Mod+K`, the shortcut and the button
// run the same handler. `F` is bound in the `list` scope only (registry), the `filter-bar` keys
// only inside the toolbar, and none of them acts while someone types or an overlay is open: the
// engine enforces that for every binding.
import { nodeFromChip, type Chip } from '@surface/domain';
import {
  Button,
  FilterBar,
  FilterChip,
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
  VisuallyHidden,
  type ButtonProps,
} from '@surface/ui';
import { ListFilter } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useApp } from '../../app/context.js';
import { cleanForSave } from '../views/view-cleanup.js';
import { isBound } from '../../command-menu/sources/shortcuts.js';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
import { announce } from '../issues/announcer.js';
import {
  PART_SELECTOR,
  chipIndexOf,
  placeFocus,
  focusIsInBar,
  moveFocus,
  type Move,
} from './bar-focus.js';
import { announcementFor, type FilterBarState } from './filter-state.js';
import { FilterBuilder } from './FilterBuilder.js';
import { FilterMenuBody } from './FilterMenu.js';
import type { ExtraMenuItem, MenuContext } from './filter-menu-model.js';
import {
  advancedSummary,
  canToggleOperator,
  chipText,
  propertyOf,
  toggleOperator,
  type FilterLookups,
} from './filter-values.js';
import builderStyles from './FilterBuilder.module.css';
import styles from './FilterMenu.module.css';

export interface FilterControlsOptions {
  readonly bar: FilterBarState;
  readonly lookups: FilterLookups;
  /** The teams the view may name: the page's team on a team list. Team chips need more than one. */
  readonly teamIds: readonly string[];
  /** The issues the list shows now: announced after a change, once, with the final count. */
  readonly count: number;
  /** Below 768 px chips are read-only (§7.3). */
  readonly narrow: boolean;
  /** Extra rows at the end of the menu (S15's "Advanced filter"). */
  readonly extras?: readonly ExtraMenuItem[];
  /** Opens the builder from an Advanced filter chip (S15). Without it the chip is read-only. */
  readonly onOpenAdvanced?: (index: number) => void;
  /** The bar's Clear (S16 changes it on a custom view). Default: remove every chip. */
  readonly onClear?: () => void;
  /** More buttons after Clear: Save ▾ (S16, S18). Their buttons carry `data-filter-part`. */
  readonly trailing?: ReactNode;
}

type Menu =
  | { readonly kind: 'closed' }
  | { readonly kind: 'add' }
  | { readonly kind: 'edit'; readonly index: number }
  | { readonly kind: 'builder'; readonly focusChip?: number };

export interface FilterControls {
  /** The Filter button, with the menu anchored to it. */
  readonly button: ReactNode;
  /** The chips; `null` while there are none. */
  readonly bar: ReactNode;
  /** Opens the menu at the Filter button, as a click does (D28). */
  readonly open: () => void;
}

/** A popover and a tooltip trigger at once: both merge onto the one button. */
function FilterButton(props: ButtonProps) {
  return (
    <Tooltip content="Filter" shortcut="F">
      <Button
        variant="secondary"
        size="sm"
        icon={<ListFilter />}
        className={styles.filterButton}
        {...props}
      >
        <VisuallyHidden>Filter</VisuallyHidden>
      </Button>
    </Tooltip>
  );
}

export function useFilterControls(options: FilterControlsOptions): FilterControls {
  const { bar, lookups, teamIds, count, narrow, extras, onClear, trailing } = options;
  const [menu, setMenu] = useState<Menu>({ kind: 'closed' });
  const openBuilder = useCallback((focusChip?: number) => {
    // After the filter menu has closed itself, which would otherwise close the builder too.
    window.setTimeout(() => {
      setMenu(focusChip === undefined ? { kind: 'builder' } : { kind: 'builder', focusChip });
    }, 0);
  }, []);
  // §7.3: below 768 px the chips are read-only and the builder isn't offered.
  const onOpenAdvanced = narrow ? options.onOpenAdvanced : (options.onOpenAdvanced ?? openBuilder);
  const barRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const closeMenu = useCallback(() => {
    setMenu({ kind: 'closed' });
  }, []);
  const ctx = useMemo<MenuContext>(
    () => ({
      lookups,
      teamIds,
      extras: [
        ...(extras ?? []),
        ...(narrow
          ? []
          : [
              {
                id: 'advanced',
                label: 'Advanced filter',
                keywords: 'adv',
                onSelect: () => {
                  openBuilder();
                },
              },
            ]),
      ],
    }),
    [lookups, teamIds, extras, narrow, openBuilder],
  );

  // A condition naming something this replica no longer holds is marked before a save.
  const app = useApp();
  const problemOf = useCallback(
    (chip: Chip): string | undefined => {
      const pool = app.readyStore?.pool;
      const node = nodeFromChip(chip);
      if (pool === undefined || node === undefined) return undefined;
      const cleaned = cleanForSave(pool, node);
      return cleaned.note !== undefined || cleaned.blocked
        ? 'This condition names something that no longer exists. Change or remove it.'
        : undefined;
    },
    [app],
  );

  // ---- Commands: one handler each, for the shortcut, Mod+K and the button ----
  const open = useCallback(() => {
    setMenu({ kind: 'add' });
  }, []);
  useCommand('filter:open', open, { when: () => menu.kind === 'closed' });
  useCommand('filter:remove-all', bar.removeAll, { when: () => bar.chips.length > 0 });
  const inBar = () => focusIsInBar(barRef.current);
  const moveBar = useCallback((direction: Move) => {
    if (barRef.current !== null) moveFocus(barRef.current, direction);
  }, []);
  useCommand(
    'filter-bar:previous',
    () => {
      moveBar('previous');
    },
    { when: inBar },
  );
  useCommand(
    'filter-bar:next',
    () => {
      moveBar('next');
    },
    { when: inBar },
  );
  useCommand(
    'filter-bar:first',
    () => {
      moveBar('first');
    },
    { when: inBar },
  );
  useCommand(
    'filter-bar:last',
    () => {
      moveBar('last');
    },
    { when: inBar },
  );
  // Enter on a part presses it (the engine takes Enter, so the button's own click doesn't run).
  useCommand(
    'filter-bar:open',
    () => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.matches(PART_SELECTOR)) active.click();
    },
    { when: inBar },
  );
  // Backspace and Delete remove the focused chip, and only while focus is on one of its parts.
  useCommand(
    'filter-bar:remove',
    () => {
      const index = chipIndexOf(document.activeElement);
      if (index !== undefined) bar.remove(index);
    },
    { when: () => inBar() && chipIndexOf(document.activeElement) !== undefined },
  );

  // ---- After a change: focus first, then one announcement with the settled count ----
  const { change, focus: intent, settled } = bar;
  useEffect(() => {
    if (change === undefined && intent === undefined) return;
    // No timer: a chip's menu is told not to restore focus when it closes with the chip's removal
    // (`shouldRestoreFocus` below), so nothing moves focus after this.
    if (intent !== undefined) placeFocus(barRef.current, buttonRef.current, intent);
    if (change !== undefined) announce(announcementFor(change, count));
    settled();
  }, [change, intent, count, settled]);

  // ---- The Filter button, and the builder that opens from it ----
  const button = (
    <Popover
      open={menu.kind === 'add' || menu.kind === 'builder'}
      onOpenChange={(next) => {
        setMenu(next ? { kind: 'add' } : { kind: 'closed' });
      }}
    >
      <PopoverTrigger>
        <FilterButton
          ref={buttonRef}
          aria-keyshortcuts={isBound('F') ? 'F' : undefined}
          data-active={bar.chips.length > 0}
        />
      </PopoverTrigger>
      {menu.kind === 'builder' ? (
        <PopoverContent
          aria-label="Advanced filter"
          align="end"
          stayUnderDialog
          className={builderStyles.popover}
        >
          <FilterBuilder
            chips={bar.chips}
            ctx={ctx}
            focusChip={menu.focusChip}
            problemOf={problemOf}
            onApply={(chips) => {
              bar.applyAdvanced(chips);
              closeMenu();
            }}
            onCancel={closeMenu}
          />
        </PopoverContent>
      ) : (
        <PopoverContent aria-label="Filter" align="start">
          <FilterMenuBody
            ctx={ctx}
            onChip={(chip) => {
              bar.add(chip);
            }}
            onClose={closeMenu}
          />
        </PopoverContent>
      )}
    </Popover>
  );

  // ---- The chips ----
  const chips =
    bar.chips.length === 0 ? null : (
      <FilterBar
        ref={barRef}
        narrow={narrow}
        trailing={
          <>
            <Button
              variant="ghost"
              size="sm"
              className={styles.clear}
              data-filter-part=""
              onClick={onClear ?? bar.removeAll}
            >
              Clear
            </Button>
            {trailing}
          </>
        }
      >
        {bar.chips.map((chip, index) => (
          <ChipView
            // The chips have no ids: the bar is a list in order, and an edit keeps the index.
            key={index}
            chip={chip}
            index={index}
            lookups={lookups}
            unreadable={bar.unreadable.has(index)}
            readOnly={narrow}
            editing={menu.kind === 'edit' && menu.index === index}
            ctx={ctx}
            onEdit={() => {
              setMenu({ kind: 'edit', index });
            }}
            onMenuClose={closeMenu}
            onReplace={(next) => {
              bar.replace(index, next);
            }}
            onRemove={() => {
              bar.remove(index);
            }}
            onOpenAdvanced={onOpenAdvanced}
          />
        ))}
      </FilterBar>
    );

  return { button, bar: chips, open };
}

interface ChipViewProps {
  readonly chip: Chip;
  readonly index: number;
  readonly lookups: FilterLookups;
  readonly unreadable: boolean;
  readonly readOnly: boolean;
  readonly editing: boolean;
  readonly ctx: MenuContext;
  readonly onEdit: () => void;
  readonly onMenuClose: () => void;
  readonly onReplace: (chip: Chip | undefined) => void;
  readonly onRemove: () => void;
  readonly onOpenAdvanced: ((index: number) => void) | undefined;
}

function ChipView(props: ChipViewProps) {
  const { chip, index, lookups, unreadable, readOnly, editing, ctx } = props;
  const removedFromMenu = useRef(false);
  const text = chipText(chip, lookups, ctx.teamIds);
  const property = propertyOf(chip);
  if (unreadable) {
    return (
      <FilterChip
        data-chip-index={index}
        variant="error"
        name={chip.kind === 'advanced' ? 'Advanced filter' : text.name}
        message="This filter can't be read. Remove it."
        onRemove={props.onRemove}
      />
    );
  }
  if (chip.kind === 'advanced' || property === undefined) {
    const summary = chip.kind === 'advanced' ? advancedSummary(chip.filter) : text.values;
    const { onOpenAdvanced } = props;
    return onOpenAdvanced === undefined ? (
      <FilterChip
        data-chip-index={index}
        variant="advanced"
        name={`Advanced filter: ${summary}`}
        summary={summary}
        readOnly
        onOpen={() => undefined}
        onRemove={props.onRemove}
      />
    ) : (
      <FilterChip
        data-chip-index={index}
        variant="advanced"
        name={`Advanced filter: ${summary}`}
        summary={summary}
        readOnly={readOnly}
        onOpen={() => {
          onOpenAdvanced(index);
        }}
        onRemove={props.onRemove}
      />
    );
  }
  return (
    <Popover
      open={editing}
      onOpenChange={(next) => {
        if (next) {
          removedFromMenu.current = false;
          props.onEdit();
        } else props.onMenuClose();
      }}
    >
      <PopoverAnchor>
        <FilterChip
          data-chip-index={index}
          name={text.name}
          property={text.property}
          operator={text.operator}
          values={text.values}
          readOnly={readOnly}
          {...(canToggleOperator(chip)
            ? {
                onOperatorClick: () => {
                  props.onReplace(toggleOperator(chip));
                },
              }
            : {})}
          onValuesClick={() => {
            removedFromMenu.current = false;
            props.onEdit();
          }}
          onRemove={props.onRemove}
        />
      </PopoverAnchor>
      <PopoverContent
        aria-label={`Change ${text.property}`}
        align="start"
        shouldRestoreFocus={() => !removedFromMenu.current}
      >
        <FilterMenuBody
          ctx={ctx}
          editing={{ property, chip }}
          onChip={(next) => {
            // Clearing the last value removes the chip, and with it the button this menu would
            // return focus to; the bar places focus itself (`focusAfterRemove`).
            removedFromMenu.current = next === undefined;
            props.onReplace(next);
          }}
          onClose={props.onMenuClose}
        />
      </PopoverContent>
    </Popover>
  );
}
