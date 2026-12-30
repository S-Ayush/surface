// SPEC-045 AC-3: the laws of `mergeDocs`. That every result is a valid document is checked where
// the editor schema is: `packages/editor/test/doc-merge.prop.test.ts`.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { mergeDocs, resolveMerge, type DocMergeChoice } from './doc-merge.js';
import { sameDocJson, type DocNodeJSON } from './doc.js';

// A small alphabet, so repeated blocks (which make a diff ambiguous) are common.
const text = fc.constantFrom('a', 'b', 'c', 'd', 'e');
const paragraph = text.map((t): DocNodeJSON => ({
  type: 'paragraph',
  content: [{ type: 'text', text: t }],
}));
const item = fc
  .tuple(paragraph, fc.boolean())
  .map(([p, checked]): DocNodeJSON => ({ type: 'taskItem', attrs: { checked }, content: [p] }));
const list = fc
  .array(item, { minLength: 1, maxLength: 4 })
  .map((content): DocNodeJSON => ({ type: 'taskList', content }));
const block = fc.oneof({ weight: 3, arbitrary: paragraph }, { weight: 1, arbitrary: list });
const doc = fc
  .array(block, { maxLength: 8 })
  .map((content): DocNodeJSON => ({ type: 'doc', content }));

const holds = (blocks: readonly DocNodeJSON[] | undefined, wanted: DocNodeJSON) =>
  (blocks ?? []).some((b) => sameDocJson(b, wanted));

const parameters = propertyParameters({ numRuns: 1000, seed: 4503 });

describe('mergeDocs (property)', { timeout: 60_000 }, () => {
  it('gives the other side when one side is unchanged', () => {
    fc.assert(
      fc.property(doc, doc, (base, other) => {
        for (const result of [mergeDocs(base, other, base), mergeDocs(base, base, other)]) {
          expect(result.kind).toBe('clean');
          if (result.kind === 'clean') expect(sameDocJson(result.doc, other)).toBe(true);
        }
      }),
      parameters,
    );
  });

  // Items both added at one place come theirs first (E-4), so their order follows the sides.
  const str = (node: DocNodeJSON) => JSON.stringify(node);
  const anyOrder = (node: DocNodeJSON): DocNodeJSON => ({
    ...node,
    content: (node.content ?? []).map((b) =>
      b.type === 'taskList'
        ? { ...b, content: [...(b.content ?? [])].sort((x, y) => (str(x) < str(y) ? -1 : 1)) }
        : b,
    ),
  });

  it('gives the same clean result with the sides swapped, up to the order of added items', () => {
    fc.assert(
      fc.property(doc, doc, doc, (base, mine, theirs) => {
        const one = mergeDocs(base, mine, theirs);
        const two = mergeDocs(base, theirs, mine);
        expect(two.kind).toBe(one.kind);
        if (one.kind === 'clean' && two.kind === 'clean') {
          expect(sameDocJson(anyOrder(one.doc), anyOrder(two.doc))).toBe(true);
        }
      }),
      parameters,
    );
  });

  it('keeps every paragraph either side added in a clean result, and in "Both"', () => {
    const paragraphs = fc
      .array(paragraph, { maxLength: 8 })
      .map((content): DocNodeJSON => ({ type: 'doc', content }));
    fc.assert(
      fc.property(paragraphs, paragraphs, paragraphs, (base, mine, theirs) => {
        const result = mergeDocs(base, mine, theirs);
        const merged = result.kind === 'clean' ? result.doc : resolveMerge(result.parts);
        for (const side of [mine, theirs]) {
          for (const added of side.content ?? []) {
            if (!holds(base.content, added)) expect(holds(merged.content, added)).toBe(true);
          }
        }
      }),
      parameters,
    );
  });
});

// Repeated and blank items added at one place (E-4): nothing lost, neither side's order changed.
describe('items added at one place (property)', { timeout: 60_000 }, () => {
  const added = fc.array(fc.constantFrom('x', 'y', ''), { maxLength: 4 });
  const toList = (texts: readonly string[]): DocNodeJSON => ({
    type: 'doc',
    content: [
      {
        type: 'bulletList',
        content: ['start', ...texts].map((t) => ({
          type: 'listItem',
          content: [
            t === ''
              ? { type: 'paragraph' }
              : { type: 'paragraph', content: [{ type: 'text', text: t }] },
          ],
        })),
      },
    ],
  });
  const textsOf = (node: DocNodeJSON) =>
    (node.content?.[0]?.content ?? [])
      .slice(1)
      .map((i) => i.content?.[0]?.content?.[0]?.text ?? '');
  const inOrder = (side: readonly string[], out: readonly string[]) => {
    let at = 0;
    for (const t of out) if (t === side[at]) at += 1;
    return at === side.length;
  };

  it('keeps every item of each side, in its order', () => {
    fc.assert(
      fc.property(added, added, (mine, theirs) => {
        const result = mergeDocs(toList([]), toList(mine), toList(theirs));
        if (result.kind !== 'clean') return;
        const out = textsOf(result.doc);
        expect(inOrder(mine, out), 'mine').toBe(true);
        expect(inOrder(theirs, out), 'theirs').toBe(true);
      }),
      parameters,
    );
  });
});

// ---------------------------------------------------------------------------
// Known edits on blocks and items with unique ids, so what a merge must hold is known exactly.

type Unit = string;
/** A paragraph (its text), or a task list (its items' texts). */
type Block = Unit | readonly Unit[];

const toNode = (block: Block): DocNodeJSON => {
  const para = (t: string): DocNodeJSON => ({
    type: 'paragraph',
    content: [{ type: 'text', text: t }],
  });
  return typeof block === 'string'
    ? para(block)
    : {
        type: 'taskList',
        content: block.map((t) => ({
          type: 'taskItem',
          attrs: { checked: false },
          content: [para(t)],
        })),
      };
};
const toDoc = (blocks: readonly Block[]): DocNodeJSON => ({
  type: 'doc',
  content: blocks.map(toNode),
});
const unitsOfNode = (node: DocNodeJSON): Unit[] =>
  node.text !== undefined ? [node.text] : (node.content ?? []).flatMap(unitsOfNode);
const unitsOf = (blocks: readonly Block[]): Unit[] => blocks.flat();

const baseBlocks = fc
  .array(fc.integer({ min: 0, max: 4 }), { minLength: 1, maxLength: 5 })
  .map((shape): Block[] =>
    shape.map((items, b) =>
      items === 0 ? `p${b}` : Array.from({ length: items }, (_, i) => `i${b}.${i}`),
    ),
  );

const edit = fc.record({
  op: fc.constantFrom('edit', 'delete', 'insert', 'move'),
  inList: fc.boolean(),
  block: fc.nat(),
  at: fc.nat(),
  to: fc.nat(),
});
type Edit = typeof edit extends fc.Arbitrary<infer T> ? T : never;
const edits = fc.array(edit, { maxLength: 3 });

/** Apply one edit to a list of entries; `fresh` makes a new text. */
function editEntries<T>(entries: T[], change: Edit, changed: (old: T) => T, fresh: T): void {
  if (change.op === 'insert') {
    entries.splice(change.at % (entries.length + 1), 0, fresh);
    return;
  }
  if (entries.length === 0) return;
  const at = change.at % entries.length;
  const [old] = entries.splice(at, change.op === 'move' || change.op === 'delete' ? 1 : 0);
  if (change.op === 'move' && old !== undefined) {
    entries.splice(change.to % (entries.length + 1), 0, old);
  }
  const current = entries[at];
  if (change.op === 'edit' && current !== undefined) entries[at] = changed(current);
}

function applyEdits(base: readonly Block[], list: readonly Edit[], side: string): Block[] {
  const blocks: Block[] = [...base];
  list.forEach((change, n) => {
    const fresh = `${side}${n}`;
    const lists = blocks.flatMap((block, i) => (typeof block === 'string' ? [] : [i]));
    const at = lists[change.block % Math.max(lists.length, 1)];
    const target = at === undefined ? undefined : blocks[at];
    if (change.inList && at !== undefined && typeof target === 'object') {
      const items = [...target];
      editEntries(items, change, (old) => `${old}-${fresh}`, fresh);
      if (items.length === 0) blocks.splice(at, 1);
      else blocks[at] = items;
    } else {
      // A whole list is never edited as a block; its items are.
      editEntries<Block>(
        blocks,
        change,
        (old) => (typeof old === 'string' ? `${old}-${fresh}` : old),
        fresh,
      );
    }
  });
  return blocks;
}

const scenario = fc.tuple(baseBlocks, edits, edits).map(([base, mine, theirs]) => ({
  base,
  mine: applyEdits(base, mine, 'm'),
  theirs: applyEdits(base, theirs, 't'),
}));

const times = (units: readonly Unit[], unit: Unit) => units.filter((u) => u === unit).length;

describe('mergeDocs with known edits (property)', { timeout: 60_000 }, () => {
  it('holds each block and item exactly as often as the two edits say', () => {
    fc.assert(
      fc.property(scenario, ({ base, mine, theirs }) => {
        const result = mergeDocs(toDoc(base), toDoc(mine), toDoc(theirs));
        if (result.kind !== 'clean') return;
        const [b, m, t] = [unitsOf(base), unitsOf(mine), unitsOf(theirs)];
        const out = unitsOfNode(result.doc);
        for (const unit of new Set([...b, ...m, ...t, ...out])) {
          const added = !b.includes(unit);
          const kept = m.includes(unit) && t.includes(unit);
          if (added)
            expect(times(out, unit), unit).toBe(m.includes(unit) || t.includes(unit) ? 1 : 0);
          else if (kept) expect(times(out, unit), unit).toBe(1);
          // Deleted or edited by a side: gone, even if the other side had moved it.
          else expect(times(out, unit), unit).toBe(0);
        }
      }),
      parameters,
    );
  });

  it('never loses a block without showing it in a conflict', () => {
    const choices = fc.array(fc.constantFrom<DocMergeChoice>('mine', 'theirs', 'both'), {
      maxLength: 6,
    });
    fc.assert(
      fc.property(scenario, choices, ({ base, mine, theirs }, chosen) => {
        const result = mergeDocs(toDoc(base), toDoc(mine), toDoc(theirs));
        if (result.kind !== 'conflict') return;
        const out = unitsOfNode(resolveMerge(result.parts, chosen));
        const shown = result.parts.flatMap((part) =>
          part.kind === 'merged' ? [] : [...part.mine, ...part.theirs].flatMap(unitsOfNode),
        );
        const [b, m, t] = [unitsOf(base), unitsOf(mine), unitsOf(theirs)];
        const wanted = [...m, ...t].filter(
          (unit) => !b.includes(unit) || (m.includes(unit) && t.includes(unit)),
        );
        for (const unit of wanted) {
          expect(out.includes(unit) || shown.includes(unit), unit).toBe(true);
        }
      }),
      parameters,
    );
  });

  it('asks when both add at one place, the same text or not, one also editing the next', () => {
    fc.assert(
      fc.property(baseBlocks, fc.nat(), fc.boolean(), (base, pick, same) => {
        const lines = unitsOf(base);
        const at = pick % lines.length;
        const next = lines[at] ?? '';
        const mine = [...lines.slice(0, at), 'new', ...lines.slice(at)];
        const theirs = [
          ...lines.slice(0, at),
          same ? 'new' : 'other',
          `${next}-t`,
          ...lines.slice(at + 1),
        ];
        const one = mergeDocs(toDoc(lines), toDoc(mine), toDoc(theirs));
        expect(one.kind).toBe('conflict');
      }),
      parameters,
    );
  });
});
