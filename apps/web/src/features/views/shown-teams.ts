// Which teams a page over several teams shows: the viewer's own, which the replica always holds,
// with a sentence naming the other teams they can see (SPEC-021 §5.4, interim until S12b).
import { Team } from '@surface/domain/model';
import { useCallback, useMemo } from 'react';
import { useApp, useObserved } from '../../app/context.js';

/** "A", "A and B", "A, B and C". */
export function listNames(names: readonly string[]): string {
  if (names.length < 2) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;
}

/** A single team's page shows that team and needs no sentence. */
export function useShownTeams(team: { readonly id: string } | undefined): {
  readonly ids: readonly string[];
  readonly note: string | undefined;
} {
  const app = useApp();
  const stored = useObserved(
    useCallback((): string => {
      const mine = app.sidebarTeams();
      const own = new Set(mine.map((t) => t.id));
      return JSON.stringify({
        mine: mine.map((t) => ({ id: t.id, name: t.name })),
        others: (app.readyStore?.pool.all(Team) ?? [])
          .filter((t) => !own.has(t.id))
          .map((t) => t.name)
          .sort((a, b) => a.localeCompare(b, 'en')),
      });
    }, [app]),
  );
  const teamId = team?.id;
  return useMemo(() => {
    if (teamId !== undefined) return { ids: [teamId], note: undefined };
    const read = JSON.parse(stored) as { mine: { id: string; name: string }[]; others: string[] };
    const shown =
      read.mine.length === 0
        ? 'This page shows the issues of your teams, and you are in none yet.'
        : `Showing issues from your teams: ${listNames(read.mine.map((t) => t.name))}.`;
    return {
      ids: read.mine.map((t) => t.id),
      note:
        read.others.length === 0
          ? undefined
          : `${shown} Issues from ${listNames(read.others)} aren't included yet.`,
    };
  }, [stored, teamId]);
}
