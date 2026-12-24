/**
 * Turns the `current`, `next` and `previous` values of a `cycle` filter into cycle ids (SPEC-032
 * §6, AC-11) before the filter is compiled. It reads the cycles the actor sees (their sync groups,
 * and an API key's team list), so the words never name a cycle of a team the actor can't see; the
 * client does the same from its replica with the same `expandCycleWords`.
 */
import {
  expandCycleWords,
  hasCycleWords,
  keyTeamLimit,
  visibleGroups,
  type Actor,
  type CycleWordFacts,
  type Filter,
} from '@surface/domain';
import { and, arrayOverlaps, inArray } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { cycles } from '../db/schema/index.js';

export async function expandCycleWordsFor(
  tx: NodePgDatabase,
  actor: Actor,
  filter: Filter,
): Promise<Filter> {
  if (!hasCycleWords(filter)) return filter;
  const keyTeams = keyTeamLimit(actor);
  const rows = await tx
    .select({
      id: cycles.id,
      teamId: cycles.teamId,
      number: cycles.number,
      state: cycles.state,
      startsAt: cycles.startsAt,
      endsAt: cycles.endsAt,
    })
    .from(cycles)
    .where(
      and(
        arrayOverlaps(cycles.syncGroups, [...visibleGroups(actor)]),
        // An empty list matches no team: only null means every team.
        keyTeams === null ? undefined : inArray(cycles.teamId, [...keyTeams]),
      ),
    );
  const facts: CycleWordFacts[] = rows.map((row) => ({
    id: row.id,
    teamId: row.teamId,
    number: row.number,
    state: row.state,
    startsAt: row.startsAt.getTime(),
    endsAt: row.endsAt.getTime(),
  }));
  return expandCycleWords(filter, facts);
}
