// The display state of one team tab (SPEC-021 §3.1, §3.6; PLAN-021 S16): the user's own display
// for the tab, else the team's default for it, read from the replica.
import type { BuiltInTab, ViewScopeLookups } from '@surface/domain';
import { Label, ViewDefault, ViewPreference } from '@surface/domain/model';
import { useCallback, useMemo } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { resolveViewState, type ResolvedViewState } from './view-state-resolver.js';

export function useTabViewState(
  teamId: string,
  tab: BuiltInTab,
): ResolvedViewState & { readonly personal: boolean } {
  const app = useApp();
  // One string, so a replica change that leaves this tab's display alone doesn't re-render.
  const stored = useObserved(
    useCallback((): string => {
      const store = app.readyStore;
      if (store === null) return 'null';
      const preference = store.pool
        .all(ViewPreference)
        .find((row) => row.target === 'team' && row.teamId === teamId && row.tab === tab);
      const fallback = store.pool
        .all(ViewDefault)
        .find((row) => row.teamId === teamId && row.tab === tab);
      return JSON.stringify({
        preference: preference?.display ?? null,
        viewDefault: fallback?.display ?? null,
        labels: store.pool.all(Label).map((label) => [label.id, label.teamId]),
      });
    }, [app, teamId, tab]),
  );
  return useMemo(() => {
    const read = JSON.parse(stored) as {
      preference: unknown;
      viewDefault: unknown;
      labels: [string, string | null][];
    } | null;
    if (read === null) return { ...resolveViewState(null, null, null), personal: false };
    const labels = new Map(read.labels.map(([id, team]) => [id.toLowerCase(), team]));
    // Only a label group in a grouping is looked up here; the other kinds are never reset.
    const lookups: ViewScopeLookups = {
      team: () => undefined,
      status: () => undefined,
      label: (id) => {
        const team = labels.get(id);
        return team === undefined ? undefined : { teamId: team };
      },
      user: () => true,
      statusNameTeams: () => [],
      labelNameTeams: () => [],
    };
    return {
      ...resolveViewState(read.preference, read.viewDefault, lookups),
      personal: read.preference !== null,
    };
  }, [stored]);
}
