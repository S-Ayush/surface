/**
 * Cycle state rules (SPEC-032 §4.1, §4.3, §4.4). Pure, shared by the client and the server; the
 * server applies them under its row locks.
 */
import type { StatusCategory } from './status-category.js';

export const CYCLE_STATES = ['upcoming', 'active', 'closing', 'completed'] as const;
export type CycleState = (typeof CYCLE_STATES)[number];

const NEXT_STATES: Readonly<Record<CycleState, readonly CycleState[]>> = {
  upcoming: ['active'],
  // `completed` directly: turning cycles off completes the active cycle without rollover.
  active: ['closing', 'completed'],
  closing: ['completed'],
  completed: [],
};

export function canCycleTransition(from: CycleState, to: CycleState): boolean {
  return NEXT_STATES[from].includes(to);
}

/** Whether an issue may be put in a cycle in this state: never a closing or completed one. */
export function cycleAcceptsIssues(state: CycleState): boolean {
  return state === 'upcoming' || state === 'active';
}

/** `name`, or "Cycle N". */
export function cycleDisplayName(cycle: {
  readonly number: number;
  readonly name: string | null;
}): string {
  return cycle.name ?? `Cycle ${String(cycle.number)}`;
}

/** `CONFLICT` for an issue put in a cycle that no longer takes any (E-4). */
export function cycleEndedMessage(ended: string, pick?: string): string {
  return pick === undefined
    ? `${ended} has ended. Pick another cycle`
    : `${ended} has ended. Pick ${pick}`;
}

/** Whether the roll moves an issue in this category to the next cycle (§4.3 step 2). */
export function rollsOver(category: StatusCategory): boolean {
  return category === 'unstarted' || category === 'started';
}

/** Whether adding an issue in this category to a cycle moves it to the first Unstarted status. */
export function cyclePromotesStatus(category: StatusCategory): boolean {
  return category === 'backlog';
}

/** Whether a sub-issue created in this category takes its parent's cycle (SPEC-030 AC-1). */
export function inheritsParentCycle(category: StatusCategory): boolean {
  return category === 'unstarted' || category === 'started';
}

/** What the rules read of a cycle. Instants in epoch milliseconds. */
export interface CycleFacts {
  readonly id: string;
  readonly number: number;
  readonly state: CycleState;
  readonly startsAt: number;
  readonly endsAt: number;
}

const byNumber = (a: CycleFacts, b: CycleFacts): number => a.number - b.number;

/** The team's `active` cycle, if it has one. A closing cycle is not current. */
export function currentCycle<C extends CycleFacts>(cycles: readonly C[]): C | undefined {
  return cycles.find((cycle) => cycle.state === 'active');
}

/** The earliest upcoming cycle. */
export function nextCycle<C extends CycleFacts>(cycles: readonly C[]): C | undefined {
  return cycles
    .filter((cycle) => cycle.state === 'upcoming')
    .sort(byNumber)
    .at(0);
}

/** The latest cycle that is closing or completed. */
export function previousCycle<C extends CycleFacts>(cycles: readonly C[]): C | undefined {
  return cycles
    .filter((cycle) => cycle.state === 'closing' || cycle.state === 'completed')
    .sort(byNumber)
    .at(-1);
}

export const CYCLE_REF_WORDS = ['current', 'next', 'previous'] as const;
export type CycleRefWord = (typeof CYCLE_REF_WORDS)[number];

/**
 * The cycle a `CycleRef` names among one team's cycles (SPEC-032 §6): an id, a number, or
 * `current` / `next` / `previous`. Undefined when the team has none such.
 */
export function resolveCycleRef<C extends CycleFacts>(
  ref: string | number,
  cycles: readonly C[],
): C | undefined {
  if (typeof ref === 'number') return cycles.find((cycle) => cycle.number === ref);
  switch (ref) {
    case 'current':
      return currentCycle(cycles);
    case 'next':
      return nextCycle(cycles);
    case 'previous':
      return previousCycle(cycles);
    default:
      return cycles.find((cycle) => cycle.id === ref.toLowerCase());
  }
}

/**
 * The cycle an issue with no cycle joins when it enters Started or Completed with auto-add on
 * (SPEC-032 §4.4): the active one; during a cooldown, the next one for Started and the previous
 * one for Completed. The caller checks the team's two settings.
 */
export function autoAddCycle<C extends CycleFacts>(
  category: StatusCategory,
  cycles: readonly C[],
): C | undefined {
  if (category !== 'started' && category !== 'completed') return undefined;
  const active = currentCycle(cycles);
  if (active !== undefined) return active;
  if (cycles.some((cycle) => cycle.state === 'closing')) {
    return category === 'started' ? nextCycle(cycles) : previousCycle(cycles);
  }
  // A cooldown: no active or closing cycle, one behind and one ahead.
  const previous = previousCycle(cycles);
  const next = nextCycle(cycles);
  if (previous === undefined || next === undefined) return undefined;
  return category === 'started' ? next : previous;
}

/**
 * Where a reopened issue goes when it sits in a completed cycle (INV-13): the active cycle, or no
 * cycle. Returns `undefined` when its cycle stays as it is.
 */
export function cycleAfterReopen<C extends CycleFacts>(
  issueCycle: CycleFacts | undefined,
  cycles: readonly C[],
): { readonly cycleId: string | null } | undefined {
  if (issueCycle?.state !== 'completed') return undefined;
  return { cycleId: currentCycle(cycles)?.id ?? null };
}

export const CYCLE_DATES_MESSAGES = {
  notUpcoming: 'Only the dates of an upcoming cycle can change',
  order: 'The cycle must end after it starts',
  overlap: 'These dates overlap another cycle. Pick dates between the cycles around it',
} as const;

/** Why `cycle` can't get these dates, or undefined if it can (AC-9, INV-15). */
export function cycleDatesProblem(
  cycle: CycleFacts,
  startsAt: number,
  endsAt: number,
  teamCycles: readonly CycleFacts[],
): keyof typeof CYCLE_DATES_MESSAGES | undefined {
  if (cycle.state !== 'upcoming') return 'notUpcoming';
  if (endsAt <= startsAt) return 'order';
  for (const other of teamCycles) {
    if (other.id === cycle.id) continue;
    if (startsAt < other.endsAt && other.startsAt < endsAt) return 'overlap';
  }
  return undefined;
}
