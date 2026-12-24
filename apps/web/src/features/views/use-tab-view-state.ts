// The display state of a team tab or a saved view (SPEC-021 §3.1, §3.6; PLAN-021 S16, S18): the
// user's own display for it, else the shared default, read from the replica.
import type { ViewScopeLookups } from '@surface/domain';
import { CustomView, Label, ViewDefault, ViewPreference } from '@surface/domain/model';
import { useCallback, useMemo } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { resolveViewState, type ResolvedViewState } from './view-state-resolver.js';
import { viewStateTargetKey, type ViewStateTarget } from './view-state-sender.js';

export function useStoredViewState(
  target: ViewStateTarget,
): ResolvedViewState & { readonly personal: boolean } {
  const app = useApp();
  const key = viewStateTargetKey(target);
  // One string, so a replica change that leaves this display alone doesn't re-render.
  const stored = useObserved(
    useCallback((): string => {
      const store = app.readyStore;
      if (store === null) return 'null';
      const preferences = store.pool.all(ViewPreference);
      const preference =
        'label' in target
          ? preferences.find((row) => row.target === 'label' && row.labelId === target.label)
          : 'myIssues' in target
            ? preferences.find((row) => row.target === 'myIssues' && row.tab === target.myIssues)
            : 'view' in target
              ? preferences.find((row) => row.target === 'view' && row.viewId === target.view)
              : preferences.find(
                  (row) =>
                    row.target === 'team' && row.teamId === target.team && row.tab === target.tab,
                );
      // My issues has no shared default: only the user's own display (SPEC-020 D18).
      const fallback =
        'myIssues' in target || 'label' in target
          ? undefined
          : 'view' in target
            ? store.pool.get(CustomView, target.view)
            : store.pool
                .all(ViewDefault)
                .find((row) => row.teamId === target.team && row.tab === target.tab);
      return JSON.stringify({
        preference: preference?.display ?? null,
        viewDefault: fallback?.display ?? null,
        labels: store.pool.all(Label).map((label) => [label.id, label.teamId]),
      });
      // The key stands for the target, which callers build anew on every render.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [app, key]),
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
      // Project and Cycle columns are never reset: a missing one just reads as No project / No cycle.
      project: () => undefined,
      cycle: () => undefined,
      milestone: () => undefined,
      issue: () => undefined,
      statusNameTeams: () => [],
      labelNameTeams: () => [],
    };
    return {
      ...resolveViewState(read.preference, read.viewDefault, lookups),
      personal: read.preference !== null,
    };
  }, [stored]);
}
