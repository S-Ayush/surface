// What the template settings pages read from the replica: the team's templates, the choices the
// property pills offer, and whether the user may change them (permissions §3.2: members and Admins).
import { useCallback } from 'react';
import { useApp, useObserved } from '../../../app/context.js';
import { readComposerWorld } from '../../issues/composer-world.js';
import { readTemplates } from '../model.js';

export function useTeamTemplates(teamId: string, member: boolean) {
  const app = useApp();
  return useObserved(
    useCallback(() => {
      const store = app.readyStore;
      const me = app.session?.userId;
      if (store === null || me === undefined) return null;
      return {
        store,
        canEdit: member || app.isAdmin() === true,
        world: readComposerWorld(store.pool, me, null, []),
        templates: readTemplates(store.pool).filter((t) => t.teamId === teamId),
      };
    }, [app, teamId, member]),
  );
}
