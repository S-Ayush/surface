// The Advanced filter builder (SPEC-021 §3.11; PLAN-021 S15): groups with All of / Any of and
// rows that use the filter menu's own pickers. It edits a draft; only Apply changes the bar.
import type { Chip } from '@surface/domain';
import {
  Button,
  FilterChip,
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from '@surface/ui';
import { ChevronDown, X } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { registerBuilder, type BuilderActions } from './active-builder.js';
import { rowsInOrder, stepIndex, TREE_PART } from './builder-keys.js';
import {
  addBlocked,
  addRow,
  chipsFromDraft,
  draftFromChips,
  firstEmptyRow,
  groupAt,
  groupPathOf,
  removeRow,
  setCondition,
  switchLogic,
  type DraftGroup,
  type DraftRow,
  type RowPath,
} from './builder-model.js';
import { FilterMenuBody } from './FilterMenu.js';
import type { MenuContext } from './filter-menu-model.js';
import {
  advancedSummary,
  canToggleOperator,
  chipText,
  propertyOf,
  toggleOperator,
} from './filter-values.js';
import styles from './FilterBuilder.module.css';

export interface FilterBuilderProps {
  readonly chips: readonly Chip[];
  readonly ctx: MenuContext;
  readonly onApply: (chips: readonly Chip[]) => void;
  readonly onCancel: () => void;
  /** The bar chip the builder was opened from: its row or group gets focus. */
  readonly focusChip?: number | undefined;
  /** Why a condition can't be saved as it is, if it can't. */
  readonly problemOf?: ((chip: Chip) => string | undefined) | undefined;
}

const REMOVE = '[data-builder-remove], [aria-label^="Remove filter "]';

const pathId = (path: RowPath) => path.join('.');

export function FilterBuilder(props: FilterBuilderProps) {
  const { chips, ctx, onApply, onCancel, focusChip, problemOf } = props;
  const [draft, setDraft] = useState<DraftGroup>(() => draftFromChips(chips));
  // Errors show only after Apply was pressed, and go as rows are filled in.
  const [tried, setTried] = useState(false);
  const root = useRef<HTMLFormElement>(null);

  // Focus starts on the clicked chip's row, else the first row, else "Add condition" (§3.11).
  useEffect(() => {
    const form = root.current;
    if (form === null) return;
    const path = focusChip === undefined || chips.length === 1 ? undefined : String(focusChip);
    // After the popover has moved focus into itself.
    const timer = window.setTimeout(() => {
      const target =
        (path === undefined
          ? null
          : form.querySelector<HTMLElement>(`[data-builder-row="${path}"]`)) ??
        form.querySelector<HTMLElement>('[role="group"] [role="treeitem"]') ??
        form.querySelector<HTMLElement>('[data-builder-add]');
      target?.focus();
      target?.scrollIntoView?.({ block: 'nearest' });
    }, 0);
    return () => {
      window.clearTimeout(timer);
    };
    // Only on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const apply = () => {
    const empty = firstEmptyRow(draft);
    if (empty === undefined) {
      onApply(chipsFromDraft(draft));
      return;
    }
    setTried(true);
    root.current?.querySelector<HTMLElement>(`[data-builder-row="${pathId(empty)}"]`)?.focus();
  };

  // Mod+K's commands act on the group of the row that last had focus (§3.11 item 7).
  const at = useRef('');
  const actions = (): BuilderActions => {
    const path = groupPathOf(draft, at.current);
    const group = groupAt(draft, path);
    // The command menu gives focus back to the Filter button: move it into the builder after that.
    const focusRow = (row: RowPath) => {
      window.setTimeout(() => {
        root.current?.querySelector<HTMLElement>(`[data-builder-row="${pathId(row)}"]`)?.focus();
      }, 0);
    };
    const add = (kind: 'empty' | 'group') => () => {
      setDraft(addRow(draft, path, kind));
      focusRow([...path, group.rows.length]);
    };
    return {
      other: group.logic === 'and' ? 'Any of' : 'All of',
      addCondition: addBlocked(draft, path, 'empty') === undefined ? add('empty') : undefined,
      addGroup: addBlocked(draft, path, 'group') === undefined ? add('group') : undefined,
      switchLogic: () => {
        setDraft(switchLogic(draft, path));
        focusRow(path);
      },
      apply,
    };
  };
  const latest = useRef(actions);
  useEffect(() => {
    latest.current = actions;
  });
  useEffect(() => registerBuilder(() => latest.current()), []);

  // The tree's own keys (§3.11 item 7). The pickers are portals, so their events are ignored.
  const onTreeKey = (event: KeyboardEvent<HTMLFormElement>) => {
    const form = root.current;
    const target = event.target;
    if (form === null || !(target instanceof HTMLElement) || !form.contains(target)) return;
    const row = target.closest<HTMLElement>('[role="treeitem"]');
    if (row === null) return;
    const rows = rowsInOrder(form);
    const parts = [
      ...row.querySelectorAll<HTMLElement>(`:scope > [data-builder-line] ${TREE_PART}`),
    ];
    const part = parts.indexOf(target);
    const move = (next: HTMLElement | undefined) => {
      event.preventDefault();
      next?.focus();
    };
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      move(rows[stepIndex(rows.indexOf(row), event.key === 'ArrowDown' ? 1 : -1, rows.length)]);
    } else if (event.key === 'ArrowRight') {
      move(parts[stepIndex(part, 1, parts.length)]);
    } else if (event.key === 'ArrowLeft') {
      move(part <= 0 ? row : parts[part - 1]);
    } else if (event.key === 'Home' || event.key === 'End') {
      move(event.key === 'Home' ? parts[0] : parts.at(-1));
    } else if (target !== row) {
      return;
    } else if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      row
        .querySelector<HTMLElement>(
          ':scope > [data-builder-line] [data-builder-open], :scope > [data-builder-line] [aria-label$="change values"]',
        )
        ?.click();
    } else if (event.key === ' ') {
      event.preventDefault();
      row.querySelector<HTMLElement>(':scope > [data-builder-line] [data-builder-logic]')?.click();
    } else if (event.key === 'Backspace' || event.key === 'Delete') {
      event.preventDefault();
      // The root group has no remove button: nothing happens, and focus stays.
      row
        .querySelector<HTMLElement>(
          ':scope > [data-builder-line] [data-builder-remove], :scope > [data-builder-line] [aria-label^="Remove filter "]',
        )
        ?.click();
    }
  };

  // Before a row goes, by key or by pointer, focus moves to a row that stays: the next one that
  // isn't inside it, else the one before.
  const onRemoveClick = (event: MouseEvent<HTMLFormElement>) => {
    const form = root.current;
    const button = event.target instanceof Element ? event.target.closest(REMOVE) : null;
    const row = button?.closest<HTMLElement>('[role="treeitem"]');
    if (form === null || !row || !form.contains(row)) return;
    const rows = rowsInOrder(form);
    const at = rows.indexOf(row);
    (rows.slice(at + 1).find((next) => !row.contains(next)) ?? rows[at - 1])?.focus();
  };

  return (
    <form
      ref={root}
      className={styles.builder}
      aria-label="Advanced filter"
      onFocus={(event) => {
        const row = event.target.closest<HTMLElement>('[data-builder-row]');
        if (row !== null) at.current = row.dataset.builderRow ?? '';
      }}
      onClickCapture={onRemoveClick}
      onSubmit={(event) => {
        event.preventDefault();
        apply();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          apply();
          return;
        }
        onTreeKey(event);
      }}
    >
      <div role="tree" aria-label="Advanced filter">
        <Group
          root={draft}
          group={draft}
          path={[]}
          ctx={ctx}
          tried={tried}
          problemOf={problemOf}
          onChange={setDraft}
          position={{ set: 1, at: 1 }}
        />
      </div>
      <div className={styles.footer}>
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="sm">
          Apply
        </Button>
      </div>
    </form>
  );
}

interface PartProps {
  readonly root: DraftGroup;
  readonly path: RowPath;
  readonly ctx: MenuContext;
  readonly tried: boolean;
  readonly problemOf: ((chip: Chip) => string | undefined) | undefined;
  readonly onChange: (root: DraftGroup) => void;
  readonly position: { readonly set: number; readonly at: number };
}

function Group(props: PartProps & { readonly group: DraftGroup }) {
  const { root, group, path, onChange } = props;
  const conditionBlocked = addBlocked(root, path, 'empty');
  const groupBlocked = addBlocked(root, path, 'group');
  const hint = conditionBlocked ?? groupBlocked;
  const name = group.logic === 'and' ? 'All of' : 'Any of';
  const count = group.rows.length;
  return (
    <div
      role="treeitem"
      aria-expanded="true"
      aria-label={`${name}, ${String(count)} ${count === 1 ? 'condition' : 'conditions'}`}
      aria-level={path.length + 1}
      aria-setsize={props.position.set}
      aria-posinset={props.position.at}
      // The root is the first tab stop; arrows move between rows.
      tabIndex={path.length === 0 ? 0 : -1}
      data-builder-row={pathId(path)}
      className={styles.group}
    >
      <div className={styles.legend} data-builder-line="">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-builder-logic=""
          aria-label={`${name}, switch to ${group.logic === 'and' ? 'Any of' : 'All of'}`}
          onClick={() => {
            onChange(switchLogic(root, path));
          }}
        >
          {name}
          <ChevronDown aria-hidden="true" className={styles.chevron} />
        </Button>
        {path.length > 0 && <RemoveButton {...props} label="Remove group" />}
      </div>
      <div role="group" className={styles.rows}>
        {group.rows.map((row, index) => (
          <Row
            key={row.id ?? index}
            {...props}
            row={row}
            path={[...path, index]}
            position={{ set: count, at: index + 1 }}
          />
        ))}
      </div>
      {count === 0 && path.length === 0 && <p className={styles.hint}>No conditions yet.</p>}
      <div className={styles.actions}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-builder-add=""
          disabled={conditionBlocked !== undefined}
          onClick={() => {
            onChange(addRow(root, path, 'empty'));
          }}
        >
          Add condition
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={groupBlocked !== undefined}
          onClick={() => {
            onChange(addRow(root, path, 'group'));
          }}
        >
          Add group
        </Button>
      </div>
      {hint !== undefined && <p className={styles.hint}>{hint}</p>}
    </div>
  );
}

function RemoveButton(props: PartProps & { readonly label: string }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      icon={<X />}
      aria-label={props.label}
      data-builder-remove=""
      data-filter-part=""
      onClick={() => {
        props.onChange(removeRow(props.root, props.path));
      }}
    />
  );
}

function Row(props: PartProps & { readonly row: DraftRow }) {
  const { row, path, root, ctx, onChange } = props;
  const [open, setOpen] = useState(false);
  if (row.kind === 'group') return <Group {...props} group={row} />;
  const chip = row.kind === 'condition' ? row.chip : undefined;
  const text = chip === undefined ? undefined : chipText(chip, ctx.lookups, ctx.teamIds);
  const label =
    chip === undefined
      ? 'Choose a filter'
      : chip.kind === 'advanced'
        ? advancedSummary(chip.filter)
        : (text?.name ?? '');
  const property = chip === undefined ? undefined : propertyOf(chip);
  const problem =
    props.tried && row.kind === 'empty'
      ? 'Pick at least one value.'
      : chip === undefined
        ? undefined
        : props.problemOf?.(chip);
  const remove = () => {
    onChange(removeRow(root, path));
  };
  return (
    <div
      role="treeitem"
      aria-label={label}
      aria-level={path.length + 1}
      aria-setsize={props.position.set}
      aria-posinset={props.position.at}
      aria-invalid={problem === undefined ? undefined : true}
      tabIndex={-1}
      className={styles.row}
      data-builder-row={pathId(path)}
    >
      <div className={styles.line} data-builder-line="">
        <Popover open={open} onOpenChange={setOpen}>
          {chip !== undefined && property !== undefined && text !== undefined ? (
            <PopoverAnchor>
              <FilterChip
                name={text.name}
                property={text.property}
                operator={text.operator}
                values={text.values}
                {...(canToggleOperator(chip)
                  ? {
                      onOperatorClick: () => {
                        onChange(setCondition(root, path, toggleOperator(chip)));
                      },
                    }
                  : {})}
                onValuesClick={() => {
                  setOpen(true);
                }}
                onRemove={remove}
              />
            </PopoverAnchor>
          ) : (
            <PopoverTrigger>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className={styles.condition}
                data-builder-open=""
                data-filter-part=""
              >
                {label}
              </Button>
            </PopoverTrigger>
          )}
          <PopoverContent aria-label="Condition" align="start">
            <FilterMenuBody
              ctx={{ lookups: ctx.lookups, teamIds: ctx.teamIds }}
              {...(chip === undefined || property === undefined
                ? {}
                : { editing: { property, chip } })}
              onChip={(next) => {
                onChange(setCondition(root, path, next));
              }}
              onClose={() => {
                setOpen(false);
              }}
            />
          </PopoverContent>
        </Popover>
        {(chip === undefined || property === undefined) && (
          <RemoveButton {...props} label={`Remove ${chip === undefined ? 'condition' : label}`} />
        )}
      </div>
      {problem !== undefined && (
        <p className={styles.error} role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}
