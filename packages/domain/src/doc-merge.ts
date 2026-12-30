/**
 * Three-way merge of two rich-text documents edited from one base (SPEC-045 §4.2, FR-COL-10).
 * Documents are lists of top-level blocks: changes to different blocks are both applied, changes
 * to the same block are left to the user. The result is a list of whole blocks taken from the
 * inputs, so it needs no editor schema here; the caller validates it (and its size) before a save.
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

/** Above this many top-level blocks a document isn't diffed: it is one conflict part. */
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
 * The changes from `base` to `next`, over a longest common subsequence of blocks. A stretch that
 * replaces as many blocks as it adds is one change per block, so an edit of two neighbouring
 * paragraphs only conflicts with the paragraph the other side edited.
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
    const removed = i - fromI;
    const added = j - fromJ;
    if (removed === added) {
      for (let k = 0; k < removed; k += 1) {
        const start = head + fromI + k;
        const blocks = next.slice(head + fromJ + k, head + fromJ + k + 1);
        found.push({ start, end: start + 1, blocks, side });
      }
    } else {
      const blocks = next.slice(head + fromJ, head + j);
      found.push({ start: head + fromI, end: head + i, blocks, side });
    }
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

/** Whether two changes can't both be applied: they share a base block or an insertion point. */
function collide(x: Change, y: Change): boolean {
  if (x.start < y.end && y.start < x.end) return true;
  return x.start === x.end && y.start === y.end && x.start === y.start;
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

/** One list changed by both sides, merged item by item, or `undefined` if they collide. */
function mergeList(
  base: readonly DocNodeJSON[],
  mine: readonly DocNodeJSON[],
  theirs: readonly DocNodeJSON[],
): DocNodeJSON[] | undefined {
  const [b] = base;
  const [m] = mine;
  const [t] = theirs;
  if (base.length !== 1 || mine.length !== 1 || theirs.length !== 1) return undefined;
  if (b === undefined || m === undefined || t === undefined || !LIST_TYPES.has(b.type)) {
    return undefined;
  }
  const alike = (other: DocNodeJSON) => other.type === b.type && sameDocJson(other.attrs, b.attrs);
  if (!alike(m) || !alike(t)) return undefined;
  const parts = mergeBlocks(blocksOf(b), blocksOf(m), blocksOf(t));
  const items: DocNodeJSON[] = [];
  for (const part of parts) {
    if (part.kind === 'conflict') return undefined;
    items.push(...part.blocks);
  }
  // Every item deleted, by one side or the other: the list goes too.
  return items.length === 0 ? [] : [{ ...b, content: items }];
}

function mergeBlocks(
  base: readonly DocNodeJSON[],
  mine: readonly DocNodeJSON[],
  theirs: readonly DocNodeJSON[],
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
    else if (sameDocJson(ours, other)) merged.push(...ours);
    else {
      const original = base.slice(start, end);
      const list = mergeList(original, ours, other);
      if (list !== undefined) merged.push(...list);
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
    return { kind: 'conflict', parts: [{ kind: 'conflict', base: b, mine: m, theirs: t }] };
  }
  const parts = mergeBlocks(b, m, t);
  if (parts.some((part) => part.kind === 'conflict')) return { kind: 'conflict', parts };
  return {
    kind: 'clean',
    doc: docOf(parts.flatMap((part) => (part.kind === 'merged' ? part.blocks : []))),
  };
}

/**
 * The document the user's choices give: `choices[n]` is for the n-th conflict part, `both` when
 * not given. `both` is theirs, then the blocks of mine that theirs doesn't already hold.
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
      const taken = new Set(part.theirs.map(canonical));
      return [...part.theirs, ...part.mine.filter((block) => !taken.has(canonical(block)))];
    }),
  );
}
