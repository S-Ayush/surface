// The Advanced filter builder (SPEC-021 §3.11; PLAN-021 S15): groups with All of / Any of and
// rows that use the filter menu's own pickers. It edits a draft; only Apply changes the bar.
import type { Chip } from '@surface/domain';
import { Button, Popover, PopoverContent, PopoverTrigger } from '@surface/ui';
import { X } from 'lucide-react';
import { useRef, useState } from 'react';
import {
  addBlocked,
  addRow,
  chipsFromDraft,
  draftFromChips,
  firstEmptyRow,
  removeRow,
  setCondition,
  switchLogic,
  type DraftGroup,
  type DraftRow,
  type RowPath,
} from './builder-model.js';
import { FilterMenuBody } from './FilterMenu.js';
import type { MenuContext } from './filter-menu-model.js';
import { advancedSummary, chipText, propertyOf } from './filter-values.js';
import styles from './FilterBuilder.module.css';

export interface FilterBuilderProps {
  readonly chips: readonly Chip[];
  readonly ctx: MenuContext;
  readonly onApply: (chips: readonly Chip[]) => void;
  readonly onCancel: () => void;
}

const pathId = (path: RowPath) => path.join('.');

export function FilterBuilder({ chips, ctx, onApply, onCancel }: FilterBuilderProps) {
  const [draft, setDraft] = useState<DraftGroup>(() => draftFromChips(chips));
  // Errors show only after Apply was pressed, and go as rows are filled in.
  const [tried, setTried] = useState(false);
  const root = useRef<HTMLFormElement>(null);

  const apply = () => {
    const empty = firstEmptyRow(draft);
    if (empty === undefined) {
      onApply(chipsFromDraft(draft));
      return;
    }
    setTried(true);
    root.current
      ?.querySelector<HTMLElement>(`[data-builder-row="${pathId(empty)}"] button`)
      ?.focus();
  };

  return (
    <form
      ref={root}
      className={styles.builder}
      aria-label="Advanced filter"
      onSubmit={(event) => {
        event.preventDefault();
        apply();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          apply();
        }
      }}
    >
      <Group root={draft} group={draft} path={[]} ctx={ctx} tried={tried} onChange={setDraft} />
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
  readonly onChange: (root: DraftGroup) => void;
}

function Group(props: PartProps & { readonly group: DraftGroup }) {
  const { root, group, path, onChange } = props;
  const conditionBlocked = addBlocked(root, path, 'empty');
  const groupBlocked = addBlocked(root, path, 'group');
  const hint = conditionBlocked ?? groupBlocked;
  const name = group.logic === 'and' ? 'All of' : 'Any of';
  return (
    <fieldset className={styles.group}>
      <legend className={styles.legend}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={`${name}. Switch to ${group.logic === 'and' ? 'Any of' : 'All of'}`}
          onClick={() => {
            onChange(switchLogic(root, path));
          }}
        >
          {name}
        </Button>
        {path.length > 0 && <RemoveButton {...props} label="Remove group" />}
      </legend>
      {group.rows.map((row, index) => (
        <Row key={index} {...props} row={row} path={[...path, index]} />
      ))}
      <div className={styles.actions}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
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
    </fieldset>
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
  let label = 'Choose a filter';
  if (chip !== undefined) {
    label =
      chip.kind === 'advanced'
        ? advancedSummary(chip.filter)
        : chipText(chip, ctx.lookups, ctx.teamIds).name;
  }
  const property = chip === undefined ? undefined : propertyOf(chip);
  return (
    <div className={styles.row} data-builder-row={pathId(path)}>
      <div className={styles.line}>
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger>
            <Button type="button" variant="ghost" size="sm" className={styles.condition}>
              {label}
            </Button>
          </PopoverTrigger>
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
        <RemoveButton {...props} label={`Remove ${chip === undefined ? 'condition' : label}`} />
      </div>
      {props.tried && row.kind === 'empty' && (
        <p className={styles.error} role="alert">
          Pick at least one value.
        </p>
      )}
    </div>
  );
}
