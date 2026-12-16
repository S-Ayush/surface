/**
 * Which teams of a multi-team view are held on the device and which are read from the server
 * (SPEC-021 §5.4 item 4, AC-43; PLAN-021 S11b). Pure: the caller reads the sizes and the locks.
 */

export interface ViewSourceCandidate {
  readonly teamId: string;
  /** Its size is reported: the replica holds it. */
  readonly stored: boolean;
  /** Stored and can't be removed to make room, so it is already counted against the room. */
  readonly fixed: boolean;
  /** This tab already follows it, so pinning it takes no place on the connection. */
  readonly followed: boolean;
  /** The stored size, or the estimate of a team that isn't stored. Undefined when unknown. */
  readonly bytes: number | undefined;
  /** 0 is the most recently opened. Null when the team was never opened here. */
  readonly openedRank: number | null;
}

export interface ViewSourcePlanInput {
  /** The view's non-member teams. */
  readonly candidates: readonly ViewSourceCandidate[];
  readonly budgetBytes: number;
  /** Everything the replica stores now. */
  readonly storedBytes: number;
  /** The size of every stored team that could be removed, candidates of this view or not. */
  readonly removableBytes: number;
  /** The free places on the connection (`pinSlots()`). */
  readonly slots: number;
  /** The teams this view already pins. A re-plan keeps every one. */
  readonly held: ReadonlySet<string>;
}

export interface ViewSourcePlan {
  readonly pinned: readonly string[];
  readonly server: readonly string[];
  readonly roomBytes: number;
  readonly leftBytes: number;
}

function compareCandidates(a: ViewSourceCandidate, b: ViewSourceCandidate): number {
  if (a.stored !== b.stored) return a.stored ? -1 : 1;
  const rank = (a.openedRank ?? Infinity) - (b.openedRank ?? Infinity);
  // Infinity - Infinity is NaN: two teams never opened fall through to their size.
  if (!Number.isNaN(rank) && rank !== 0) return rank;
  const size = (a.bytes ?? Infinity) - (b.bytes ?? Infinity);
  if (!Number.isNaN(size) && size !== 0) return size;
  return a.teamId < b.teamId ? -1 : a.teamId > b.teamId ? 1 : 0;
}

export function planViewSource(input: ViewSourcePlanInput): ViewSourcePlan {
  const roomBytes = input.budgetBytes - (input.storedBytes - input.removableBytes);
  const pinned: string[] = [];
  const server: string[] = [];
  let left = roomBytes;
  let slots = input.slots;
  const seen = new Set<string>();
  for (const candidate of [...input.candidates].sort(compareCandidates)) {
    if (seen.has(candidate.teamId)) continue;
    seen.add(candidate.teamId);
    if (input.held.has(candidate.teamId)) {
      pinned.push(candidate.teamId);
      if (!candidate.fixed) left -= candidate.bytes ?? 0;
      continue;
    }
    const cost = candidate.stored && candidate.fixed ? 0 : candidate.bytes;
    const needsSlot = !candidate.followed;
    if (cost === undefined || (cost > 0 && cost > left) || (needsSlot && slots <= 0)) {
      server.push(candidate.teamId);
      continue;
    }
    pinned.push(candidate.teamId);
    left -= cost;
    if (needsSlot) slots -= 1;
  }
  return { pinned, server, roomBytes, leftBytes: left };
}
