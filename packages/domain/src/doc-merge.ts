/**
 * Three-way merge of two rich-text documents edited from one base (SPEC-045 §4.2, FR-COL-10).
 * Documents are lists of top-level blocks: changes to different blocks are both applied, changes
 * to the same block are left to the user, except list items both sides added at one place, which
 * are both kept. A merge that would repeat text, or move text the other side edited or deleted,
 * is a conflict too. The result is a list of whole blocks taken from the inputs, so it needs no editor schema here; the caller validates it (and its size) before a save.
 */
import { EMPTY_DOC, sameDocJson, type DocNodeJSON } from './doc.js';

/** A stretch of merged blocks, or a place where both sides changed the text differently. */
export type DocMergePart =
  | { readonly kind: 'merged'; readonly blocks: readonly DocNodeJSON[] }
  | {
      readonly kind: 'conflict';
      readonly base: readonly DocNodeJSON[];
      readonly mine: readonly DocNodeJSON[];
      readonly theirs: readonly DocNodeJSON[];
    };

export type DocMergeResult =
  | { readonly kind: 'clean'; readonly doc: DocNodeJSON }
  | { readonly kind: 'conflict'; readonly parts: readonly DocMergePart[] };

/** What the user takes at one conflict part. `both` is theirs, then mine. */
export type DocMergeChoice = 'theirs' | 'mine' | 'both';

/**
 * Above this many top-level blocks a document isn't diffed: it is one conflict part. A list with
 * more items isn't merged item by item. The diff's memory grows with the square of the count.
 */
export const DOC_MERGE_MAX_BLOCKS = 2000;

/** Lists whose items are merged one by one when both sides changed the list. */
const LIST_TYPES: ReadonlySet<string> = new Set(['bulletList', 'orderedList', 'taskList']);

/** Base blocks `start`..`end` (exclusive; equal for an insertion) became `blocks`. */
interface Change {
  readonly start: number;
  readonly end: number;
  readonly blocks: readonly DocNodeJSON[];
  readonly side: 'mine' | 'theirs';
}

const blocksOf = (doc: DocNodeJSON): readonly DocNodeJSON[] => doc.content ?? [];

/** A string equal for two values exactly when `sameDocJson` says they are equal. */
function canonical(value: unknown): string {
  if (typeof value !== 'object' || value === null) return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.keys(value)
    .filter((key) => Reflect.get(value, key) !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(Reflect.get(value, key))}`)
    .join(',')}}`;
}

/**
 * The changes from `base` to `next`, over a longest common subsequence of blocks. Neighbouring
 * blocks changed together are one change: text may have moved between them, so no block of the
 * stretch can be taken without the others.
 */
function changes(
  base: readonly DocNodeJSON[],
  next: readonly DocNodeJSON[],
  side: Change['side'],
): Change[] {
  const ids = new Map<string, number>();
  const idOf = (block: DocNodeJSON) => {
    const key = canonical(block);
    let id = ids.get(key);
    if (id === undefined) ids.set(key, (id = ids.size));
    return id;
  };
  const a = base.map(idOf);
  const b = next.map(idOf);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail += 1;
  }
  const n = a.length - head - tail;
  const m = b.length - head - tail;
  // length[i][j]: the common subsequence of a from i and b from j, within the differing middle.
  const width = m + 1;
  const length = new Uint16Array((n + 1) * width);
  const at = (i: number, j: number) => length[i * width + j] ?? 0;
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      length[i * width + j] =
        a[head + i] === b[head + j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const found: Change[] = [];
  let i = 0;
  let j = 0;
  let fromI = 0;
  let fromJ = 0;
  const flush = () => {
    if (i === fromI && j === fromJ) return;
    const blocks = next.slice(head + fromJ, head + j);
    found.push({ start: head + fromI, end: head + i, blocks, side });
  };
  while (i < n || j < m) {
    if (i < n && j < m && a[head + i] === b[head + j]) {
      flush();
      i += 1;
      j += 1;
      fromI = i;
      fromJ = j;
    } else if (j >= m || (i < n && at(i + 1, j) >= at(i, j + 1))) {
      i += 1;
    } else {
      j += 1;
    }
  }
  flush();
  return found;
}

const inserts = (change: Change) => change.start === change.end;
const grows = (change: Change) => change.blocks.length > change.end - change.start;

/**
 * Whether two changes can't both be applied: they share a base block or an insertion point, or
 * one inserts right beside a change that also adds blocks, so their order is anyone's guess.
 */
function collide(x: Change, y: Change): boolean {
  if (x.start < y.end && y.start < x.end) return true;
  const beside = (insert: Change, other: Change) =>
    inserts(insert) && grows(other) && (insert.start === other.start || insert.start === other.end);
  return beside(x, y) || beside(y, x);
}

/** Base blocks `start`..`end` with one side's changes of a cluster applied. */
function apply(
  base: readonly DocNodeJSON[],
  cluster: readonly Change[],
  side: Change['side'],
  start: number,
  end: number,
): DocNodeJSON[] {
  const out: DocNodeJSON[] = [];
  let next = start;
  for (const change of cluster) {
    if (change.side !== side) continue;
    out.push(...base.slice(next, change.start), ...change.blocks);
    next = change.end;
  }
  out.push(...base.slice(next, end));
  return out;
}

/** Whether two nodes are lists of one kind with equal attributes. */
function sameList(a: DocNodeJSON, b: DocNodeJSON): boolean {
  return LIST_TYPES.has(a.type) && a.type === b.type && sameDocJson(a.attrs, b.attrs);
}

/** A paragraph or list item holding no text and nothing but blank ones. */
function isBlank(node: DocNodeJSON): boolean {
  if (node.type !== 'paragraph' && node.type !== 'listItem' && node.type !== 'taskItem') {
    return false;
  }
  return blocksOf(node).every(isBlank);
}

/** Blocks that hold other blocks; any other block holds text, or nothing. */
const CONTAINER_TYPES: ReadonlySet<string> = new Set([
  ...LIST_TYPES,
  'listItem',
  'taskItem',
  'blockquote',
]);

/** How often each non-blank block holding text occurs, at any depth, whatever holds it. */
function countLeaves(
  blocks: readonly DocNodeJSON[],
  counts = new Map<string, number>(),
): Map<string, number> {
  for (const block of blocks) {
    if (isBlank(block)) continue;
    if (CONTAINER_TYPES.has(block.type)) countLeaves(blocksOf(block), counts);
    else {
      const key = canonical(block);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * Whether both sides removed more of one text than they added in common, and each added text the
 * other didn't. A block moved and edited looks like one removed and another added, so there is no
 * telling whether the two new ones are that block: the user says.
 */
function rewrittenTwice(
  base: ReadonlyMap<string, number>,
  mine: ReadonlyMap<string, number>,
  theirs: ReadonlyMap<string, number>,
): boolean {
  let removed = 0;
  let shared = 0;
  let onlyMine = false;
  let onlyTheirs = false;
  for (const key of new Set([...base.keys(), ...mine.keys(), ...theirs.keys()])) {
    const was = base.get(key) ?? 0;
    const ours = (mine.get(key) ?? 0) - was;
    const other = (theirs.get(key) ?? 0) - was;
    if (ours < 0 && other < 0) removed += Math.min(-ours, -other);
    if (ours > 0 && other > 0) shared += Math.min(ours, other);
    if (ours > Math.max(other, 0)) onlyMine = true;
    if (other > Math.max(ours, 0)) onlyTheirs = true;
  }
  return removed > shared && onlyMine && onlyTheirs;
}

/**
 * Whether `merged` can't be trusted with the text (SPEC-045 §4.2). Either both sides removed one
 * text and each added its own, which may be one block both moved and edited differently; or it
 * holds some text more often than the two edits leave of it:
 * what the base had, plus what each side added, less what each side removed (what both removed
 * counts once). So a block one side moved can't come back after the other edited or deleted it,
 * and one both moved to different places isn't there twice. Counted, not aligned: a move looks
 * the same as a removal and an addition, and two diffs need not pick the same one.
 */
function misplaces(
  merged: readonly DocNodeJSON[],
  base: readonly DocNodeJSON[],
  mine: readonly DocNodeJSON[],
  theirs: readonly DocNodeJSON[],
): boolean {
  const [b, m, t] = [countLeaves(base), countLeaves(mine), countLeaves(theirs)];
  if (rewrittenTwice(b, m, t)) return true;
  return [...countLeaves(merged)].some(([key, count]) => {
    const was = b.get(key) ?? 0;
    const ours = m.get(key) ?? 0;
    const other = t.get(key) ?? 0;
    const left = ours < was && other < was ? Math.min(ours, other) : ours + other - was;
    return count > left;
  });
}

/** One list changed by both sides, merged item by item, or `undefined` if they collide. */
function mergeList(
  base: DocNodeJSON,
  mine: DocNodeJSON,
  theirs: DocNodeJSON,
): DocNodeJSON[] | undefined {
  if (!sameList(base, mine) || !sameList(base, theirs)) return undefined;
  const [b, m, t] = [blocksOf(base), blocksOf(mine), blocksOf(theirs)];
  if (Math.max(b.length, m.length, t.length) > DOC_MERGE_MAX_BLOCKS) return undefined;
  const items: DocNodeJSON[] = [];
  for (const part of mergeBlocks(b, m, t, true)) {
    if (part.kind === 'conflict') return undefined;
    items.push(...part.blocks);
  }
  if (misplaces(items, b, m, t)) return undefined;
  // Every item deleted, by one side or the other: the list goes too.
  return items.length === 0 ? [] : [{ ...base, content: items }];
}

/**
 * A stretch both sides changed, block by block, when all three are as long: a block only one
 * side changed is taken from it, and a list both changed is merged. `undefined` when a block
 * changed by both can't be, which makes the whole stretch a conflict.
 */
function mergeStretch(
  base: readonly DocNodeJSON[],
  mine: readonly DocNodeJSON[],
  theirs: readonly DocNodeJSON[],
): DocNodeJSON[] | undefined {
  if (sameDocJson(mine, theirs)) return [...mine];
  if (mine.length !== base.length || theirs.length !== base.length) return undefined;
  const out: DocNodeJSON[] = [];
  for (const [i, was] of base.entries()) {
    const ours = mine[i];
    const other = theirs[i];
    if (ours === undefined || other === undefined) return undefined;
    if (sameDocJson(ours, other) || sameDocJson(other, was)) out.push(ours);
    else if (sameDocJson(ours, was)) out.push(other);
    else {
      const list = mergeList(was, ours, other);
      if (list === undefined) return undefined;
      out.push(...list);
    }
  }
  return out;
}

/**
 * The items both sides added at one place: theirs, then mine. A run of identical items both
 * start with is listed once; a blank item always stays. `undefined` when they share an item
 * otherwise: listing it once would drop or reorder one side's, and twice may repeat it.
 */
function keepBoth(
  mine: readonly DocNodeJSON[],
  theirs: readonly DocNodeJSON[],
): DocNodeJSON[] | undefined {
  if (sameDocJson(mine, theirs)) return [...theirs];
  let run = 0;
  for (const item of mine) {
    if (isBlank(item) || !sameDocJson(item, theirs[run])) break;
    run += 1;
  }
  const rest = mine.slice(run);
  const after = theirs.slice(run);
  const shared = rest.some(
    (item) => !isBlank(item) && after.some((other) => sameDocJson(other, item)),
  );
  return shared ? undefined : [...theirs, ...rest];
}

/** `items`: the blocks are one list's items, so two insertions at one place are both kept. */
function mergeBlocks(
  base: readonly DocNodeJSON[],
  mine: readonly DocNodeJSON[],
  theirs: readonly DocNodeJSON[],
  items = false,
): DocMergePart[] {
  const all = [...changes(base, mine, 'mine'), ...changes(base, theirs, 'theirs')].sort(
    (x, y) => x.start - y.start || x.end - y.end,
  );
  const clusters: Change[][] = [];
  for (const change of all) {
    const last = clusters.at(-1);
    if (last?.some((other) => other.side !== change.side && collide(other, change))) {
      last.push(change);
    } else {
      clusters.push([change]);
    }
  }

  const parts: DocMergePart[] = [];
  let merged: DocNodeJSON[] = [];
  const flush = () => {
    if (merged.length > 0) parts.push({ kind: 'merged', blocks: merged });
    merged = [];
  };
  let next = 0;
  for (const cluster of clusters) {
    const start = Math.min(...cluster.map((change) => change.start));
    const end = Math.max(...cluster.map((change) => change.end));
    merged.push(...base.slice(next, start));
    next = end;
    const ours = apply(base, cluster, 'mine', start, end);
    const other = apply(base, cluster, 'theirs', start, end);
    if (cluster.every((change) => change.side === 'mine')) merged.push(...ours);
    else if (cluster.every((change) => change.side === 'theirs')) merged.push(...other);
    else {
      const original = base.slice(start, end);
      const added = items && cluster.every(inserts) ? keepBoth(ours, other) : undefined;
      const both = added ?? mergeStretch(original, ours, other);
      if (both !== undefined) merged.push(...both);
      else {
        flush();
        parts.push({ kind: 'conflict', base: original, mine: ours, theirs: other });
      }
    }
  }
  merged.push(...base.slice(next));
  flush();
  return parts;
}

/** A document of `blocks`; one with none left is the empty document. */
function docOf(blocks: readonly DocNodeJSON[]): DocNodeJSON {
  return blocks.length === 0 ? EMPTY_DOC : { type: 'doc', content: blocks };
}

/**
 * The stretches all three agree on at both ends, and everything between them as one conflict:
 * for a document too large to diff, or a merge that would misplace text.
 */
function allConflict(
  base: readonly DocNodeJSON[],
  mine: readonly DocNodeJSON[],
  theirs: readonly DocNodeJSON[],
): DocMergePart[] {
  const shortest = Math.min(base.length, mine.length, theirs.length);
  const agree = (a: DocNodeJSON | undefined, b: DocNodeJSON | undefined, c?: DocNodeJSON) =>
    sameDocJson(a, b) && sameDocJson(a, c);
  let head = 0;
  while (head < shortest && agree(base[head], mine[head], theirs[head])) head += 1;
  let tail = 0;
  while (
    tail < shortest - head &&
    agree(base.at(-1 - tail), mine.at(-1 - tail), theirs.at(-1 - tail))
  ) {
    tail += 1;
  }
  const middle = (blocks: readonly DocNodeJSON[]) => blocks.slice(head, blocks.length - tail);
  const parts: DocMergePart[] = [
    { kind: 'merged', blocks: base.slice(0, head) },
    { kind: 'conflict', base: middle(base), mine: middle(mine), theirs: middle(theirs) },
    { kind: 'merged', blocks: base.slice(base.length - tail) },
  ];
  return parts.filter((part) => part.kind === 'conflict' || part.blocks.length > 0);
}

/**
 * Merge the edits `base` → `mine` and `base` → `theirs`. `clean` when they don't touch;
 * otherwise the parts in document order, for `resolveMerge`.
 */
export function mergeDocs(
  base: DocNodeJSON,
  mine: DocNodeJSON,
  theirs: DocNodeJSON,
): DocMergeResult {
  if (sameDocJson(base, theirs) || sameDocJson(mine, theirs)) return { kind: 'clean', doc: mine };
  if (sameDocJson(base, mine)) return { kind: 'clean', doc: theirs };
  const [b, m, t] = [blocksOf(base), blocksOf(mine), blocksOf(theirs)];
  if (Math.max(b.length, m.length, t.length) > DOC_MERGE_MAX_BLOCKS) {
    return { kind: 'conflict', parts: allConflict(b, m, t) };
  }
  const parts = mergeBlocks(b, m, t);
  if (parts.some((part) => part.kind === 'conflict')) return { kind: 'conflict', parts };
  const blocks = parts.flatMap((part) => (part.kind === 'merged' ? part.blocks : []));
  if (misplaces(blocks, b, m, t)) return { kind: 'conflict', parts: allConflict(b, m, t) };
  return { kind: 'clean', doc: docOf(blocks) };
}

/**
 * Takes from `have` the entries `taken` doesn't account for: each equal one is used up once.
 * A blank block is always kept.
 */
function without(have: readonly DocNodeJSON[], taken: readonly DocNodeJSON[]): DocNodeJSON[] {
  const left = new Map<string, number>();
  for (const block of taken) {
    const key = canonical(block);
    left.set(key, (left.get(key) ?? 0) + 1);
  }
  return have.filter((block) => {
    if (isBlank(block)) return true;
    const key = canonical(block);
    const count = left.get(key) ?? 0;
    if (count > 0) left.set(key, count - 1);
    return count === 0;
  });
}

/**
 * Theirs, then what mine holds beyond it. Two lists of one kind become one, so the items both
 * have aren't listed twice.
 */
function takeBoth(mine: readonly DocNodeJSON[], theirs: readonly DocNodeJSON[]): DocNodeJSON[] {
  const out = [...theirs];
  const rest: DocNodeJSON[] = [];
  const joined = new Set<number>();
  for (const block of without(mine, theirs)) {
    const at = out.findIndex((other, i) => !joined.has(i) && sameList(other, block));
    const list = out[at];
    if (list === undefined) rest.push(block);
    else {
      joined.add(at);
      const items = blocksOf(list);
      out[at] = { ...list, content: [...items, ...without(blocksOf(block), items)] };
    }
  }
  return [...out, ...rest];
}

/**
 * The document the user's choices give: `choices[n]` is for the n-th conflict part, `both` when
 * not given.
 */
export function resolveMerge(
  parts: readonly DocMergePart[],
  choices: readonly (DocMergeChoice | undefined)[] = [],
): DocNodeJSON {
  let conflict = 0;
  return docOf(
    parts.flatMap((part) => {
      if (part.kind === 'merged') return part.blocks;
      const choice = choices[conflict++] ?? 'both';
      if (choice === 'mine') return part.mine;
      if (choice === 'theirs') return part.theirs;
      return takeBoth(part.mine, part.theirs);
    }),
  );
}
