// The review of a conflict (SPEC-045 §3 flow 3, §7): the places both changed, in document order,
// each with Theirs, Mine or Both and a preview of the result. "Both" can bring back the old text
// of a block only one side changed, so its result is listed block by block: each says whose it is,
// an old version is marked, and any can be left out before saving.
import {
  EMPTY_DOC,
  resolveMerge,
  sameDocJson,
  type DocMergeChoice,
  type DocMergePart,
  type DocNodeJSON,
} from '@surface/domain';
import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { Button } from '../Button/Button.js';
import { Dialog } from '../Dialog/Dialog.js';
import { SegmentedControl } from '../SegmentedControl/SegmentedControl.js';
import styles from './MergeDialog.module.css';

export type MergeDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  parts: readonly DocMergePart[];
  /** Shows blocks as the reader would see them. */
  renderBlocks: (blocks: readonly DocNodeJSON[]) => ReactNode;
  /** Why the result can't be saved; Save is off while it says so. */
  problem?: (doc: DocNodeJSON) => string | undefined;
  onSave: (doc: DocNodeJSON) => void;
};

const CHOICES = [
  { value: 'theirs', label: 'Theirs' },
  { value: 'mine', label: 'Mine' },
  { value: 'both', label: 'Both' },
] as const;

/** A block of a result, or one item of a list in it. */
interface Unit {
  readonly list: DocNodeJSON | undefined;
  readonly node: DocNodeJSON;
}

const unitsOf = (blocks: readonly DocNodeJSON[]): Unit[] =>
  blocks.flatMap<Unit>((block) =>
    block.type === 'bulletList' || block.type === 'orderedList' || block.type === 'taskList'
      ? (block.content ?? []).map((node) => ({ list: block, node }))
      : [{ list: undefined, node: block }],
  );

/** The blocks the units make, items of one list together again. */
function blocksFrom(units: readonly Unit[]): DocNodeJSON[] {
  const out: { list: DocNodeJSON | undefined; items: DocNodeJSON[] }[] = [];
  for (const { list, node } of units) {
    const last = out.at(-1);
    if (list !== undefined && last?.list === list) last.items.push(node);
    else out.push({ list, items: [node] });
  }
  return out.flatMap(({ list, items }) =>
    list === undefined ? items : [{ ...list, content: items }],
  );
}

const holds = (units: readonly Unit[], node: DocNodeJSON) =>
  units.some((unit) => sameDocJson(unit.node, node));

type Conflict = Extract<DocMergePart, { kind: 'conflict' }>;

/** Where each unit of "Both" comes from, and whether one side had changed or removed it. */
function describeBoth(part: Conflict) {
  const units = unitsOf(resolveMerge([part], ['both']).content ?? []);
  const base = unitsOf(part.base);
  const mine = unitsOf(part.mine);
  const theirs = unitsOf(part.theirs);
  return units.map((unit) => {
    const inTheirs = holds(theirs, unit.node);
    const inMine = holds(mine, unit.node);
    const old = holds(base, unit.node) && inMine !== inTheirs;
    return { unit, from: inTheirs ? 'Theirs' : 'Mine', old };
  });
}

interface Chosen {
  readonly choice: DocMergeChoice;
  /** Units of "Both" the user left out. */
  readonly out: ReadonlySet<number>;
}

const DEFAULT: Chosen = { choice: 'both', out: new Set() };

function blocksOfPart(part: Conflict, { choice, out }: Chosen): readonly DocNodeJSON[] {
  if (choice === 'mine') return part.mine;
  if (choice === 'theirs') return part.theirs;
  const kept = describeBoth(part).filter((_, i) => !out.has(i));
  return blocksFrom(kept.map((entry) => entry.unit));
}

export function MergeDialog({
  open,
  onOpenChange,
  parts,
  renderBlocks,
  problem,
  onSave,
}: MergeDialogProps) {
  // By the part's content, so a choice survives the parts being computed again for a newer
  // version (SPEC-045 §4.3 item 3).
  const [chosen, setChosen] = useState<ReadonlyMap<string, Chosen>>(new Map());
  const keys = parts.map((part) => JSON.stringify(part));
  const chosenFor = (i: number) => chosen.get(keys[i] ?? '') ?? DEFAULT;
  const choose = (i: number, next: Chosen) => {
    setChosen(new Map(chosen).set(keys[i] ?? '', next));
  };
  const blocks = parts.flatMap((part, i) =>
    part.kind === 'merged' ? part.blocks : blocksOfPart(part, chosenFor(i)),
  );
  const result: DocNodeJSON = blocks.length === 0 ? EMPTY_DOC : { type: 'doc', content: blocks };
  const why = open ? problem?.(result) : undefined;
  const save = () => {
    if (why === undefined) onSave(result);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    event.stopPropagation();
    save();
  };
  const shown = (content: readonly DocNodeJSON[], empty: string) =>
    content.length === 0 ? <p className={styles.empty}>{empty}</p> : renderBlocks(content);
  const conflicts = parts.filter((part) => part.kind === 'conflict').length;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title="Review and merge"
      description="Choose what to keep where both of you changed the text."
      footer={
        <div className={styles.footer} onKeyDown={onKeyDown}>
          {why !== undefined && (
            <p role="alert" className={styles.problem}>
              {why}
            </p>
          )}
          <Button
            onClick={() => {
              onOpenChange(false);
            }}
          >
            Cancel
          </Button>
          <Button variant="primary" disabled={why !== undefined} onClick={save}>
            Save merged
          </Button>
        </div>
      }
    >
      <div className={styles.parts} onKeyDown={onKeyDown}>
        {parts.map((part, i) => {
          if (part.kind === 'merged') {
            // A little unchanged text around each place, not the whole document.
            const before = i > 0 ? part.blocks.slice(0, 1) : [];
            const after = i < parts.length - 1 ? part.blocks.slice(-1) : [];
            const around =
              before.length > 0 && part.blocks.length < 2 ? before : [...before, ...after];
            const context = conflicts === 0 ? part.blocks : around;
            return (
              <div key={keys[i]} className={styles.context}>
                {renderBlocks(context)}
              </div>
            );
          }
          const current = chosenFor(i);
          const number = parts.slice(0, i + 1).filter((p) => p.kind === 'conflict').length;
          return (
            <section
              key={keys[i]}
              className={styles.part}
              aria-label={`Change ${number} of ${conflicts}`}
            >
              <div className={styles.sides}>
                <div className={styles.side}>
                  <h3 className={styles.heading}>Theirs</h3>
                  {shown(part.theirs, 'Deleted')}
                </div>
                <div className={styles.side}>
                  <h3 className={styles.heading}>Mine</h3>
                  {shown(part.mine, 'Deleted')}
                </div>
              </div>
              <div className={styles.choice}>
                <span className={styles.heading}>Keep</span>
                <SegmentedControl
                  size="sm"
                  aria-label={`Keep, change ${number}`}
                  options={CHOICES}
                  value={current.choice}
                  onValueChange={(choice) => {
                    choose(i, { ...current, choice });
                  }}
                />
              </div>
              <div className={styles.result} role="group" aria-label={`Result ${number}`}>
                {current.choice === 'both' ? (
                  <ul className={styles.units}>
                    {describeBoth(part).map(({ unit, from, old }, j) => {
                      const left = current.out.has(j);
                      return (
                        <li key={j} className={styles.unit} data-old={old} data-left={left}>
                          <div className={styles.unitText}>{renderBlocks(blocksFrom([unit]))}</div>
                          <span className={styles.tag}>{old ? `Old text · ${from}` : from}</span>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-pressed={left}
                            aria-label={`Leave out block ${j + 1} of change ${number}`}
                            onClick={() => {
                              const out = new Set(current.out);
                              if (left) out.delete(j);
                              else out.add(j);
                              choose(i, { ...current, out });
                            }}
                          >
                            {left ? 'Put back' : 'Leave out'}
                          </Button>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  shown(blocksOfPart(part, current), 'Nothing: the text is deleted')
                )}
              </div>
            </section>
          );
        })}
      </div>
    </Dialog>
  );
}
