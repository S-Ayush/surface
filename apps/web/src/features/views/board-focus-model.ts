/**
 * Where focus goes on a board (SPEC-020 §3.11, AC-18; PLAN-020 S18). Cards are addressed by key,
 * so focus follows its card through live re-sorts; positions are looked up each time.
 */

export interface FocusLane {
  readonly collapsed: boolean;
  /** Per column, the keys of the cards, top to bottom. */
  readonly columns: readonly (readonly string[])[];
}

export interface CardAt {
  readonly lane: number;
  readonly column: number;
  readonly index: number;
}

export function findCard(lanes: readonly FocusLane[], key: string | null): CardAt | null {
  if (key === null) return null;
  for (const [lane, { collapsed, columns }] of lanes.entries()) {
    if (collapsed) continue;
    for (const [column, keys] of columns.entries()) {
      const index = keys.indexOf(key);
      if (index >= 0) return { lane, column, index };
    }
  }
  return null;
}

const keyAt = (lanes: readonly FocusLane[], at: CardAt): string | null =>
  lanes[at.lane]?.columns[at.column]?.[at.index] ?? null;

export function firstCard(lanes: readonly FocusLane[]): string | null {
  for (const { collapsed, columns } of lanes) {
    if (collapsed) continue;
    for (const keys of columns) if (keys[0] !== undefined) return keys[0];
  }
  return null;
}

/** `J` and `K`: within the column, then on into the same column of the next or previous lane. */
export function moveVertical(
  lanes: readonly FocusLane[],
  key: string | null,
  delta: 1 | -1,
): string | null {
  const at = findCard(lanes, key);
  if (at === null) return firstCard(lanes);
  const here = lanes[at.lane]?.columns[at.column] ?? [];
  const inside = here[at.index + delta];
  if (inside !== undefined) return inside;
  for (let lane = at.lane + delta; lane >= 0 && lane < lanes.length; lane += delta) {
    const part = lanes[lane];
    if (part === undefined || part.collapsed) continue;
    const keys = part.columns[at.column] ?? [];
    const next = delta === 1 ? keys[0] : keys[keys.length - 1];
    if (next !== undefined) return next;
  }
  return key;
}

/** `←` and `→`: the nearest card by index in the previous or next non-empty column of the lane. */
export function moveHorizontal(
  lanes: readonly FocusLane[],
  key: string | null,
  delta: 1 | -1,
): string | null {
  const at = findCard(lanes, key);
  if (at === null) return firstCard(lanes);
  const columns = lanes[at.lane]?.columns ?? [];
  for (let column = at.column + delta; column >= 0 && column < columns.length; column += delta) {
    const keys = columns[column] ?? [];
    if (keys.length > 0) return keys[Math.min(at.index, keys.length - 1)] ?? key;
  }
  return key;
}

/** Focus after the board changed: the same card if it is still shown, else its old neighbour. */
export function resolveBoardFocus(
  before: readonly FocusLane[],
  after: readonly FocusLane[],
  key: string | null,
): string | null {
  if (key === null) return null;
  if (findCard(after, key) !== null) return key;
  const was = findCard(before, key);
  if (was === null) return firstCard(after);
  const keys = after[was.lane]?.columns[was.column] ?? [];
  const near = keys[Math.min(was.index, keys.length - 1)];
  if (near !== undefined && !after[was.lane]?.collapsed) return near;
  return keyAt(after, was) ?? firstCard(after);
}
