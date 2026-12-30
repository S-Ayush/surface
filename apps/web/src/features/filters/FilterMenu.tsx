// The filter menu's body (SPEC-021 §3.2 items 1 to 3): a search field and the filterable
// properties, with quick filters found by typing, and the SPEC-012 PropertyPicker as the sub-page
// of each property. It sits in a popover anchored to the Filter button (D28), or to a chip's values
// when the chip is edited. It only builds chips; `FilterBarHost` owns the state.
import type { Chip } from '@surface/domain';
import { parseDueDate } from '@surface/domain';
import { DatePicker, PropertyPicker, type PropertyPickerOption } from '@surface/ui';
import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { localToday } from '../issues/useIssueRows.js';
import { menuItems, type MenuContext, type MenuItem } from './filter-menu-model.js';
import {
  PROPERTY_NAMES,
  chipFromChoices,
  choicesFor,
  customDateValue,
  dateChoices,
  dueDateChoices,
  isDateProperty,
  isRelativeDate,
  isSelected,
  selectedDateChoice,
  type Choice,
  type FilterProperty,
} from './filter-values.js';
import styles from './FilterMenu.module.css';

export interface FilterMenuBodyProps {
  readonly ctx: MenuContext;
  /** Editing a chip: open straight on its property's page with its values checked. */
  readonly editing?: { readonly property: FilterProperty; readonly chip: Chip };
  /** The chip to add or write over the edited one; `undefined` when nothing is picked. */
  readonly onChip: (chip: Chip | undefined) => void;
  /** Closes the popover (a pick, `Enter`, `Esc`); focus goes back to where it opened from. */
  readonly onClose: () => void;
}

type Page =
  | { readonly kind: 'root' }
  | { readonly kind: 'property'; readonly property: FilterProperty }
  | { readonly kind: 'custom-date'; readonly property: FilterProperty };

export function FilterMenuBody({ ctx, editing, onChip, onClose }: FilterMenuBodyProps) {
  const [page, setPage] = useState<Page>(
    editing === undefined ? { kind: 'root' } : { kind: 'property', property: editing.property },
  );
  const previous = editing?.chip;

  if (page.kind === 'root') {
    return (
      <RootPage
        ctx={ctx}
        onProperty={(property) => {
          setPage({ kind: 'property', property });
        }}
        onChip={(chip) => {
          onChip(chip);
          onClose();
        }}
        onClose={onClose}
      />
    );
  }
  const { property } = page;
  if (property === 'title') {
    return (
      <TextPage
        label="Title contains"
        initial={previous?.kind === 'title' ? previous.value : ''}
        onApply={(text) => {
          onChip(text === '' ? undefined : { kind: 'title', value: text });
          onClose();
        }}
      />
    );
  }
  if (page.kind === 'custom-date') {
    const today = localToday();
    // The day the chip names now, if it names one: a date field stores a day or an instant.
    const held =
      previous?.kind === 'date' && previous.field === property && !isRelativeDate(previous.value)
        ? previous.value
        : null;
    return (
      <DatePicker
        label={PROPERTY_NAMES[property]}
        clearable={false}
        value={held === null || held.length === 10 ? held : localToday(new Date(held))}
        today={today}
        parse={(text) => parseDueDate(text, today)}
        onChange={(day) => {
          if (day === null) return;
          const value = customDateValue(property, day);
          if (value !== undefined && isDateProperty(property)) {
            onChip({
              kind: 'date',
              field: property,
              op: previous?.kind === 'date' ? previous.op : 'after',
              value,
            });
          }
        }}
        onClose={onClose}
      />
    );
  }
  if (isDateProperty(property)) {
    return (
      <DatePage
        property={property}
        previous={previous}
        onCustom={() => {
          setPage({ kind: 'custom-date', property });
        }}
        onChip={(chip) => {
          onChip(chip);
          onClose();
        }}
        onClose={onClose}
      />
    );
  }
  return (
    <ValuesPage
      property={property}
      ctx={ctx}
      previous={previous}
      onChip={onChip}
      onClose={onClose}
    />
  );
}

// ---- Root: search + properties + quick filters --------------------------------------------

function RootPage({
  ctx,
  onProperty,
  onChip,
  onClose,
}: {
  ctx: MenuContext;
  onProperty: (property: FilterProperty) => void;
  onChip: (chip: Chip) => void;
  onClose: () => void;
}) {
  const listId = useId();
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState(0);
  const items = useMemo(() => menuItems(query, ctx), [query, ctx]);
  const active = items[Math.min(highlight, Math.max(items.length - 1, 0))];

  function choose(item: MenuItem | undefined) {
    if (item === undefined) return;
    if (item.kind === 'property') onProperty(item.property);
    else if (item.kind === 'quick') onChip(item.chip);
    else {
      item.extra.onSelect();
      onClose();
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setHighlight((current) => (current + step + items.length) % Math.max(items.length, 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(active);
    }
  }

  return (
    <div className={styles.menu}>
      <input
        role="combobox"
        aria-expanded="true"
        aria-controls={listId}
        aria-activedescendant={active === undefined ? undefined : `${listId}-${active.id}`}
        aria-label="Filter by"
        className={styles.search}
        placeholder="Filter…"
        autoComplete="off"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setHighlight(0);
        }}
        onKeyDown={onKeyDown}
      />
      <div role="listbox" id={listId} aria-label="Filter properties" className={styles.list}>
        {items.map((item, index) => (
          <div
            key={item.id}
            id={`${listId}-${item.id}`}
            role="option"
            aria-selected={active?.id === item.id}
            data-highlighted={index === highlight || undefined}
            className={styles.option}
            onMouseDown={(event) => {
              event.preventDefault();
            }}
            onMouseMove={() => {
              setHighlight(index);
            }}
            onClick={() => {
              choose(item);
            }}
          >
            {item.label}
          </div>
        ))}
        {items.length === 0 && <div className={styles.empty}>No matches</div>}
      </div>
    </div>
  );
}

// ---- Values: the SPEC-012 PropertyPicker, multi-select -------------------------------------

function pickerOption(choice: Choice): PropertyPickerOption {
  return {
    id: choice.id,
    label: choice.label,
    ...(choice.keywords === undefined ? {} : { keywords: choice.keywords }),
    ...(choice.group === undefined ? {} : { group: choice.group }),
  };
}

function ValuesPage({
  property,
  ctx,
  previous,
  onChip,
  onClose,
}: {
  property: FilterProperty;
  ctx: MenuContext;
  previous: Chip | undefined;
  onChip: (chip: Chip | undefined) => void;
  onClose: () => void;
}) {
  const choices = useMemo(
    () => choicesFor(property, ctx.lookups, ctx.teamIds),
    [property, ctx.lookups, ctx.teamIds],
  );
  const options = useMemo(() => choices.map(pickerOption), [choices]);
  const checked = useMemo(
    () => choices.filter((choice) => isSelected(previous, choice)).map((choice) => choice.id),
    [choices, previous],
  );
  return (
    <PropertyPicker
      mode="multi"
      label={PROPERTY_NAMES[property]}
      placeholder={`${PROPERTY_NAMES[property]}…`}
      options={options}
      values={checked}
      onApply={(ids) => {
        const picked = choices.filter((choice) => ids.includes(choice.id));
        onChip(chipFromChoices(property, picked, choices, previous));
      }}
      onClose={onClose}
    />
  );
}

// ---- Dates: relative choices, then a custom date -------------------------------------------

const CUSTOM_DATE = 'custom';

function DatePage({
  property,
  previous,
  onCustom,
  onChip,
  onClose,
}: {
  property: FilterProperty;
  previous: Chip | undefined;
  onCustom: () => void;
  onChip: (chip: Chip) => void;
  onClose: () => void;
}) {
  const choices = dateChoices(property);
  // `Custom date…` moves to the next page; the picker's own close must not close the menu then.
  const wentCustom = useRef(false);
  // SPEC-021 §3.2 item 4: only Due date lists "No due date", first (an `exists: false` chip).
  const noDate = property === 'dueDate' ? dueDateChoices()[0] : undefined;
  const options: PropertyPickerOption[] = [
    ...(noDate === undefined ? [] : [{ id: noDate.id, label: noDate.label }]),
    ...choices.map((choice) => ({ id: choice.id, label: choice.label })),
    { id: CUSTOM_DATE, label: 'Custom date…' },
  ];
  return (
    <PropertyPicker
      mode="single"
      label={PROPERTY_NAMES[property]}
      placeholder={`${PROPERTY_NAMES[property]}…`}
      options={options}
      // The choice an edited chip is, by operator and value; a calendar day is "Custom date…".
      value={
        noDate !== undefined && isSelected(previous, noDate)
          ? noDate.id
          : previous?.kind === 'date' && previous.field === property
            ? (selectedDateChoice(property, previous) ??
              (isRelativeDate(previous.value) ? null : CUSTOM_DATE))
            : null
      }
      onSelect={(id) => {
        if (noDate !== undefined && id === noDate.id) {
          // A new chip, or the edited one with its operator ("is not No due date" stays): nothing
          // of a date choice is carried over (`keptValues` only reads values chips).
          const chip = chipFromChoices('dueDate', [noDate], dueDateChoices(), previous);
          if (chip !== undefined) onChip(chip);
          return;
        }
        if (id === CUSTOM_DATE) {
          wentCustom.current = true;
          onCustom();
          return;
        }
        const choice = choices.find((c) => c.id === id);
        if (choice === undefined || !isDateProperty(property)) return;
        // A choice always uses its own operator and day, so "Overdue" on an "after" chip saves
        // `lt P0D` and means overdue (the user's choice, 2026-12-01). A custom date keeps the
        // chip's operator, below.
        onChip({ kind: 'date', field: property, op: choice.op, value: choice.value });
      }}
      onClose={() => {
        if (!wentCustom.current) onClose();
      }}
    />
  );
}

// ---- A text or date field --------------------------------------------------------------

function TextPage({
  label,
  initial,
  onApply,
}: {
  label: string;
  initial: string;
  onApply: (text: string) => void;
}) {
  const [text, setText] = useState(initial);
  return (
    <form
      className={styles.menu}
      onSubmit={(event) => {
        event.preventDefault();
        onApply(text.trim());
      }}
    >
      <input
        autoFocus
        type="text"
        aria-label={label}
        className={styles.search}
        placeholder={`${label}…`}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
        }}
      />
    </form>
  );
}
