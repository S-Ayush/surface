/**
 * The placement engine of the manual order (SPEC-020 §4.3 items 3 and 6, ADR-0027, PLAN-020 S11).
 * `issue.update` calls it with one placement and PLAN-022's `issue.bulkUpdate` with the applied
 * elements of a chunk.
 *
 * Two modes, told by `ctx.order.respace`:
 * - **Normal:** `placeKeys` computes every key in memory, in input order, and throws
 *   `RespaceNeeded` before any write when one is over `ctx.order.maxKeyLength`. The executor then
 *   reruns the call once in re-space mode. `RespaceNeeded` is never caught or wrapped here.
 * - **Re-space:** the caller takes the order lock exclusive and the key locks, then
 *   `planRespace` (unlocked reads) names the runs of rows to rewrite, `lockPlan` locks them and the
 *   call's own issues in ONE ascending-id statement, and `placeInRespace` (after the caller's own
 *   checks and skips) rewrites each run in one gap with `keysBetween` through `repo.updateEach`,
 *   and returns the call's own keys. It never throws `RespaceNeeded`.
 *
 * Own issues of the call (PLAN-022 S10 part E, the user's approval of 2026-12-24) are rows like any
 * other in a re-space: they take slots in the window, and one that stays put inside a renumbered
 * stretch gets a new key with the rest of it. Which placements get a key (G) is chosen once, and
 * the bounds of a key leave out exactly G.
 */
import {
  keyBetween,
  keysBetween,
  resolveSkippedAnchors,
  type MovePosition,
  type PositionPatch,
} from '@surface/domain';
import { RespaceNeeded } from '../../executor/errors.js';
import type { IssueAccess, IssueWriteContext, OrderRow } from './write-types.js';

/** One issue of a call and where it goes: neighbours are resolved ids, absent when unresolved. */
export interface Placement {
  readonly id: string;
  readonly after?: string | null | undefined;
  readonly before?: string | null | undefined;
}

/** Runs read at most this many rows each side of an insertion point to begin with (item 6). */
const FIRST_WIDTH = 50;
/** The whole call rewrites at most this many run rows (item 6). */
const MAX_RUN_ROWS = 1000;

const cmp = (aKey: string, aId: string, bKey: string, bId: string): number =>
  aKey === bKey ? (aId < bId ? -1 : aId > bId ? 1 : 0) : aKey < bKey ? -1 : 1;

/**
 * The placements that apply, with the neighbours the skips leave them (SPEC-020 §4.3 item 2): a
 * neighbour naming a skipped element is replaced along the chain. An issue named as its own
 * neighbour is treated as absent. A placement left with neither side is dropped.
 */
export function effectivePlacements(
  placements: readonly Placement[],
  skipped: ReadonlySet<number> = new Set(),
): Placement[] {
  const patches: PositionPatch[] = placements.map((p) => ({
    id: p.id,
    position: { after: p.after ?? null, before: p.before ?? null },
  }));
  const positions: (MovePosition | null)[] = resolveSkippedAnchors(patches, skipped);
  const out: Placement[] = [];
  placements.forEach((p, i) => {
    const position = positions[i];
    if (position === null || position === undefined || skipped.has(i)) return;
    const after = position.after === p.id ? null : (position.after ?? null);
    const before = position.before === p.id ? null : (position.before ?? null);
    if (after !== null || before !== null) out.push({ id: p.id, after, before });
  });
  return out;
}

/**
 * `lo` and `hi` of SPEC-020 §4.3 item 3, or `[undefined, null]` when both neighbours are absent.
 * Only live issues the actor can see count when a bound is looked up; the issues in `excluding` are
 * left out of the read. `held` are keys assigned in memory and not saved yet (out-of-plan keys
 * and the new keys of edited rows): they bound too, at their new key.
 */
async function bounds(
  access: IssueAccess,
  excluding: readonly string[],
  held: readonly string[],
  afterKey: string | undefined,
  beforeKey: string | undefined,
): Promise<[string | null | undefined, string | null]> {
  const above = async (key: string): Promise<string | null> => {
    const stored = (await access.visibleKeyAbove(key, excluding)) ?? null;
    const near = held.filter((k) => k > key && (stored === null || k < stored)).sort()[0];
    return near ?? stored;
  };
  const below = async (key: string): Promise<string | null> => {
    const stored = (await access.visibleKeyBelow(key, excluding)) ?? null;
    const near = held
      .filter((k) => k < key && (stored === null || k > stored))
      .sort()
      .at(-1);
    return near ?? stored;
  };
  if (afterKey !== undefined) {
    // `lo >= hi`: someone moved a neighbour meanwhile, so the issue goes directly after `after` (E4).
    const hi = beforeKey !== undefined && beforeKey > afterKey ? beforeKey : await above(afterKey);
    return [afterKey, hi];
  }
  if (beforeKey !== undefined) return [await below(beforeKey), beforeKey];
  return [undefined, null];
}

/** How `provisionalKeys` reads bounds. */
interface KeyOptions {
  /** Keys already final but not saved (placed in a run, or an edited run row): anchors and bounds. */
  readonly known?: ReadonlyMap<string, string>;
  /**
   * Planning only: the issues left out of every bound (the call's own ids, SPEC-020 §4.3 item 3).
   * Without it the bounds leave out exactly the placements that get a key (G) and `known`.
   */
  readonly excluding?: readonly string[];
  /** Keys assigned during this pass bound the later ones too (out-of-plan placement). */
  readonly assignedBound?: boolean;
}

/**
 * The key each placement would get, in input order, whatever its length. **G**, the placements that
 * get a key, is chosen once, in input order: a placement joins G when at least one neighbour exists,
 * an earlier member of G or an issue the actor can see (a later placement counts at its stored key).
 * A neighbour that is gone or invisible is absent, exactly like an unknown id. A placement outside G
 * has no key (its `position` is ignored) and, staying put, still bounds the others at its stored key.
 */
async function provisionalKeys(
  ctx: IssueWriteContext,
  placements: readonly Placement[],
  options: KeyOptions = {},
): Promise<Map<string, string>> {
  const { access } = ctx;
  const known = options.known ?? new Map<string, string>();
  const neighbours = new Map<string, Promise<string | undefined>>();
  const stored = (id: string) => {
    let key = neighbours.get(id);
    if (key === undefined) neighbours.set(id, (key = access.neighbourKey(id)));
    return key;
  };
  // Pass 1: who gets a key.
  const group = new Set<string>();
  const exists = async (ref: string | null | undefined) =>
    ref !== null &&
    ref !== undefined &&
    (group.has(ref) || known.has(ref) || (await stored(ref)) !== undefined);
  for (const p of placements) {
    if ((await exists(p.after)) || (await exists(p.before))) group.add(p.id);
  }
  // Pass 2: the keys, bounded by everything that stays where it is.
  const excluding = options.excluding ?? [...group, ...known.keys()];
  const keys = new Map(known);
  const keyOf = async (ref: string | null | undefined) =>
    ref === null || ref === undefined ? undefined : (keys.get(ref) ?? (await stored(ref)));
  const result = new Map<string, string>();
  for (const p of placements) {
    if (!group.has(p.id)) continue;
    const held = options.assignedBound === true || known.size > 0 ? [...keys.values()] : [];
    const [lo, hi] = await bounds(
      access,
      excluding,
      held,
      await keyOf(p.after),
      await keyOf(p.before),
    );
    if (lo === undefined) continue;
    const key = keyBetween(lo, hi, ctx.order.jitter());
    keys.set(p.id, key);
    result.set(p.id, key);
  }
  return result;
}

/**
 * Normal mode: the key of each applied placement (absent for one with no neighbour), or
 * `RespaceNeeded` before any write when one is over the key limit (item 6, E35).
 */
export async function placeKeys(
  ctx: IssueWriteContext,
  placements: readonly Placement[],
): Promise<Map<string, string>> {
  const keys = await provisionalKeys(ctx, placements);
  for (const key of keys.values()) {
    if (key.length > ctx.order.maxKeyLength) throw new RespaceNeeded();
  }
  return keys;
}

/** A gap of the order to rewrite: the rows in it (ascending) and the keys just outside. */
interface Run {
  /** Key of the row below the run, null at the start of the order. */
  lo: string | null;
  /** Key of the row above the run, null at the end. */
  hi: string | null;
  rows: OrderRow[];
}

/** What `planRespace` decided, to lock and then place. */
export interface RespacePlan {
  /** The keys the placements would get over the limit; they say where each one sorts. */
  readonly provisional: ReadonlyMap<string, string>;
  readonly runs: Run[];
  /** True when the 1,000-row cap stopped the growth: keys may stay over the limit. */
  readonly capped: boolean;
  /** Every row to lock, ascending: the runs' rows (own rows included) and the call's own issues. */
  readonly lockIds: string[];
}

const sortRows = (rows: OrderRow[]) =>
  rows.sort((a, b) => cmp(a.sortOrder, a.id, b.sortOrder, b.id));

/**
 * Re-space mode, step 1: plan the runs with plain reads. Each insertion point is where the
 * provisional key would sort among **every** row (hidden rows and any lifecycle state included);
 * the run takes up to `width` rows each side, doubling `width` until `keysBetween` fits the limit,
 * with at most 1,000 run rows for the call (then the keys may stay over the limit). Runs that
 * touch merge. The call's own issues (`ownIds`) are rows of a run like any other, and every one of
 * them is locked.
 */
export async function planRespace(
  ctx: IssueWriteContext,
  placements: readonly Placement[],
  ownIds: readonly string[] = placements.map((p) => p.id),
): Promise<RespacePlan> {
  // Planning's bounds leave every own issue out, as before (the in-plan rule is not changed).
  const provisional = await provisionalKeys(ctx, placements, { excluding: ownIds });
  const own = ownIds;
  const points = [...provisional.values()].sort();
  const limit = ctx.order.maxKeyLength;
  let width = Math.max(
    1,
    Math.min(FIRST_WIDTH, Math.floor(MAX_RUN_ROWS / 2 / (points.length || 1))),
  );
  let best: Run[] = [];
  let capped = false;
  for (;;) {
    const runs = await buildRuns(ctx.access, points, width);
    const total = runs.reduce((sum, run) => sum + run.rows.length, 0);
    if (total > MAX_RUN_ROWS && best.length > 0) {
      capped = true;
      break;
    }
    best = runs;
    const fits = runs.every((run) => {
      const n = run.rows.length + countIn(run, provisional);
      return keysBetween(run.lo, run.hi, n, limit, () => 0).every((k) => k.length <= limit);
    });
    if (fits) break;
    // The widest the first rounds allow: more rows each side cannot be read than the cap.
    if (total >= MAX_RUN_ROWS || width >= MAX_RUN_ROWS) {
      capped = true;
      break;
    }
    width *= 2;
  }
  const ids = new Set<string>(own);
  for (const run of best) for (const row of run.rows) ids.add(row.id);
  return { provisional, runs: best, capped, lockIds: [...ids].sort() };
}

function countIn(run: Run, provisional: ReadonlyMap<string, string>): number {
  let n = 0;
  for (const key of provisional.values()) if (inside(run, key)) n += 1;
  return n;
}

const inside = (run: Run, key: string) =>
  (run.lo === null || key > run.lo) && (run.hi === null || key < run.hi);

async function buildRuns(
  access: IssueAccess,
  points: readonly string[],
  width: number,
): Promise<Run[]> {
  const runs: Run[] = [];
  for (const point of points) {
    const last = runs.at(-1);
    // Already inside the run before it (it was read for a nearer point): nothing more to read.
    if (last !== undefined && inside(last, point) && last.rows.length > 0) {
      const first = last.rows[0];
      const end = last.rows.at(-1);
      if (
        first !== undefined &&
        end !== undefined &&
        point >= first.sortOrder &&
        point <= end.sortOrder
      ) {
        continue;
      }
    }
    // Own issues are rows of the window too (part E): none is left out.
    const { below, above } = await access.keysAround(point, width, []);
    const nearBelow = below.slice(0, width);
    const nearAbove = above.slice(0, width);
    const run: Run = {
      lo: below.length > width ? (below[width]?.sortOrder ?? null) : null,
      hi: above.length > width ? (above[width]?.sortOrder ?? null) : null,
      rows: sortRows([...nearBelow, ...nearAbove]),
    };
    // Runs that touch or overlap are one run: the earlier one's low end, this one's high end.
    if (last !== undefined && (last.hi === null || run.lo === null || run.lo < last.hi)) {
      const seen = new Set(last.rows.map((r) => r.id));
      last.rows = sortRows([...last.rows, ...run.rows.filter((r) => !seen.has(r.id))]);
      last.hi = run.hi;
    } else {
      runs.push(run);
    }
  }
  return runs;
}

/**
 * Re-space mode, step 2: lock every row the plan names and the call's own issues (`extra`) in one
 * ascending-id statement, never grown afterwards. Returns the rows that still exist with their keys
 * (the plan's re-read under the locks); a run row that was purged since the plan drops out.
 */
export async function lockPlan(
  ctx: IssueWriteContext,
  plan: RespacePlan,
  extra: readonly string[] = [],
): Promise<void> {
  const ids = [...new Set([...plan.lockIds, ...extra])].sort();
  const held = new Map((await ctx.access.lockOrderRows(ids)).map((r) => [r.id, r.sortOrder]));
  for (const run of plan.runs) {
    run.rows = run.rows.flatMap((row) => {
      const key = held.get(row.id);
      return key === undefined ? [] : [{ id: row.id, sortOrder: key }];
    });
  }
}

/**
 * Re-space mode, step 3 (after the caller's own checks and the skip rule): assign `keysBetween` to
 * each run and the placements that sort into it, and write the run rows through `repo.updateEach`
 * (only `sortOrder`, no history, no event, no `updatedAt`). **Every run is renumbered, also when no
 * placement is left** (SPEC-020 §4.3 item 6, "for every gap"). The returned map holds the keys the
 * caller saves with the issue's own write: the placements, and the rows in `edited` (own issues
 * that passed their checks) that lie in a run and stay put. An own row that was skipped is written
 * here like any other. A placement that falls outside every planned run (a skip moved its anchor)
 * is written last, in input order, with `keyBetween` over the final keys, over the limit if need
 * be, with no extra lock. At most one `warn` line for keys over the limit.
 */
export async function placeInRespace(
  ctx: IssueWriteContext,
  plan: RespacePlan,
  placements: readonly Placement[],
  edited: ReadonlySet<string> = new Set(),
): Promise<Map<string, string>> {
  const limit = ctx.order.maxKeyLength;
  const result = new Map<string, string>();
  // The skips may have moved an anchor: where each placement sorts is recomputed from the
  // positions that now apply, over the same (locked) rows, with plain reads.
  const provisional = await provisionalKeys(ctx, placements);
  const rewritten: { id: string; patch: { sortOrder: string } }[] = [];
  let longest = 0;
  const assigned = new Set<string>();
  for (const run of plan.runs) {
    type Item = { key: string; id: string; kind: 'placed' | 'edited' | 'other' };
    // A placement that gets a key leaves the run it was read in: it is placed where it now sorts.
    const items: Item[] = run.rows
      .filter((r) => !provisional.has(r.id))
      .map((r) => ({ key: r.sortOrder, id: r.id, kind: edited.has(r.id) ? 'edited' : 'other' }));
    for (const p of placements) {
      const key = provisional.get(p.id);
      if (key !== undefined && inside(run, key)) items.push({ key, id: p.id, kind: 'placed' });
    }
    items.sort((a, b) => cmp(a.key, a.id, b.key, b.id));
    const keys = keysBetween(run.lo, run.hi, items.length, limit, (bound) =>
      ctx.order.random(bound),
    );
    items.forEach((item, i) => {
      const key = keys[i];
      if (key === undefined) return;
      longest = Math.max(longest, key.length);
      if (item.kind === 'other') rewritten.push({ id: item.id, patch: { sortOrder: key } });
      else {
        result.set(item.id, key);
        if (item.kind === 'placed') assigned.add(item.id);
      }
    });
  }
  if (rewritten.length > 0) {
    await ctx.repo.updateEach('Issue', rewritten, { touchUpdatedAt: false });
  }
  // Out-of-plan placements: the final keys of what this call re-spaced are in the database now,
  // except those of the call's own rows, which are saved with their writes: they are held here.
  const rest = placements.filter((p) => provisional.has(p.id) && !assigned.has(p.id));
  if (rest.length > 0) {
    const placed = await provisionalKeys(ctx, rest, { known: result, assignedBound: true });
    for (const [id, key] of placed) {
      result.set(id, key);
      longest = Math.max(longest, key.length);
    }
  }
  if (longest > limit) ctx.warn({ keyLength: longest }, 'issue order keys over the limit');
  return result;
}
