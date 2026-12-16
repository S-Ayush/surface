// "Add ENG to favorites" / "Remove ENG favorite", one per team (SPEC-021 §3.7, §3.10). Offered on
// the team's own pages and by search.
import { uuidv7 } from '@surface/domain';
import { Favorite } from '@surface/domain/model';
import { favoriteAdd, favoriteRemove } from '@surface/operations';
import { toast } from '@surface/ui';
import type { Command, CommandContext, CommandSource } from '../model.js';

const favoriteOf = (ctx: CommandContext, teamId: string) => {
  const me = ctx.actor?.userId;
  if (ctx.store === null || me === undefined) return undefined;
  return ctx.store.pool
    .all(Favorite)
    .find((row) => row.userId === me && row.target === 'team' && row.teamId === teamId);
};

function toggle(ctx: CommandContext, teamId: string): void {
  const { store } = ctx;
  if (store === null) return;
  const failed = () => {
    toast({ tone: 'danger', message: 'Your favorites could not be changed. Try again.' });
  };
  const existing = favoriteOf(ctx, teamId);
  try {
    const sent =
      existing === undefined
        ? store.dispatch(favoriteAdd, { id: uuidv7(), target: { team: teamId } })
        : store.dispatch(favoriteRemove, { favorite: existing.id });
    sent.then(undefined, failed);
  } catch (error) {
    // The cap is refused before anything is sent, with the server's own message.
    if (error instanceof Error) toast({ message: error.message });
    else failed();
  }
}

export const teamFavoriteSource: CommandSource = (ctx) =>
  ctx.teams().map((team): Command => {
    const added = favoriteOf(ctx, team.id) !== undefined;
    return {
      id: `favorite:team:${team.id}`,
      title: added ? `Remove ${team.key} favorite` : `Add ${team.key} to favorites`,
      section: 'settings',
      keywords: [team.name, 'star', 'favorite team'],
      when: (current) => current.store !== null && current.actor !== null,
      appliesTo: (current) =>
        current.target.kind === 'team' && current.target.ids.includes(team.id),
      run: (current) => {
        toggle(current, team.id);
      },
    };
  });
