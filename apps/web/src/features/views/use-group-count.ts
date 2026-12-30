// What a list's group headers count (SPEC-020 §3.3): the issues, or their estimate total. Offered
// only where a team of the view uses estimates.
import type { ViewState } from '@surface/domain';
import { Team } from '@surface/domain/model';
import { useSyncStore } from '@surface/sync-react';
import { useCallback } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { viewStateSenderFor, type ViewStateTarget } from './view-state-sender.js';

/** `teamId` null is a view over every team (My issues). */
export function useGroupCount(teamId: string | null, target: ViewStateTarget, state: ViewState) {
  const app = useApp();
  const sender = viewStateSenderFor(useSyncStore());
  const offered = useObserved(
    useCallback(
      () =>
        app.readyStore?.pool
          .all(Team)
          .some((t) => (teamId === null || t.id === teamId) && t.estimateScale !== 'off') ?? false,
      [app, teamId],
    ),
  );
  if (!offered) return undefined;
  return {
    mode: state.groupCount,
    toggle: () => {
      sender.setViewState(target, {
        ...state,
        groupCount: state.groupCount === 'estimate' ? 'issues' : 'estimate',
      });
    },
  };
}
