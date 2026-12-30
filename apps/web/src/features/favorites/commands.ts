// "Add to favorites" and "Remove favorite" in Mod+K and item menus (SPEC-021 §3.10): the command
// acts on its target.
import { uuidv7 } from '@surface/domain';
import { Favorite } from '@surface/domain/model';
import { favoriteAdd, favoriteRemove } from '@surface/operations';
import { toast } from '@surface/ui';
import type { CommandContext } from '../../command-menu/model.js';
import type { OperationCommand } from '../../command-menu/sources/operations.js';
import { favoriteAdded, favoriteRefused } from './favorite-cap.js';

const failed = () => {
  toast({ tone: 'danger', message: 'Your favorites could not be changed. Try again.' });
};

function targetOf(ctx: CommandContext) {
  const { target } = ctx;
  const id = target.kind === 'global' ? undefined : target.ids[0];
  if (id === undefined) return undefined;
  if (target.kind === 'view') return { view: id };
  if (target.kind === 'label') return { label: id };
  return target.kind === 'member' ? { user: id } : undefined;
}

function add(ctx: CommandContext): void {
  const { store } = ctx;
  const target = targetOf(ctx);
  if (store === null || target === undefined) return;
  try {
    const id = uuidv7();
    store.dispatch(favoriteAdd, { id, target }).then(undefined, failed);
    favoriteAdded(store.pool, ctx.actor?.userId, id);
  } catch (error) {
    if (error instanceof Error) favoriteRefused(store, ctx.actor?.userId, error.message);
    else failed();
  }
}

function remove(ctx: CommandContext): void {
  const { store } = ctx;
  if (store === null) return;
  const target = targetOf(ctx);
  const favorite =
    ctx.target.kind === 'favorite'
      ? ctx.target.ids[0]
      : store.pool
          .all(Favorite)
          .find(
            (row) =>
              target !== undefined &&
              (('view' in target && row.viewId === target.view) ||
                ('label' in target && row.labelId === target.label) ||
                ('user' in target && row.targetUserId === target.user)),
          )?.id;
  if (favorite === undefined) return;
  store.dispatch(favoriteRemove, { favorite }).then(undefined, failed);
}

export const FAVORITE_COMMANDS: Readonly<Record<string, OperationCommand>> = {
  'favorite.add': { suggest: false, refs: () => ({}), run: add },
  'favorite.remove': { suggest: false, destructive: false, refs: () => ({}), run: remove },
};
