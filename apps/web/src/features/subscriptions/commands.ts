// "Subscribe" and "Unsubscribe" in `Mod+K` and the row's context menu (SPEC-040 §7). Two entries,
// each offered only when it would change something, so the menu says which way it goes.
import type { PropertyCommand } from '../../command-menu/sources/properties.js';
import type { CommandContext } from '../../command-menu/model.js';
import { toggleSubscription, subscriptionPlan } from './subscription.js';

const offers = (ctx: CommandContext, subscribed: boolean): boolean => {
  const userId = ctx.actor?.userId;
  if (ctx.store === null || userId === undefined || ctx.target.kind === 'global') return false;
  return subscriptionPlan(ctx.store.pool, userId, ctx.target.ids)?.subscribed === subscribed;
};

function entry(subscribed: boolean): PropertyCommand {
  return {
    id: subscribed ? 'prop:issue.subscribe' : 'prop:issue.unsubscribe',
    title: subscribed ? 'Subscribe' : 'Unsubscribe',
    keywords: ['follow', 'unfollow', 'watch', 'notifications'],
    section: 'settings',
    appliesTo: ['issue', 'issues'],
    operation: 'subscription.set',
    shortcut: 'issue:subscribe',
    refs: ({ target }) => {
      const id = target.kind === 'global' ? undefined : target.ids[0];
      return id === undefined ? {} : { issue: { id } };
    },
    offered: (ctx) => offers(ctx, subscribed),
    run: (ctx) => {
      const userId = ctx.actor?.userId;
      if (ctx.store === null || userId === undefined || ctx.target.kind === 'global') return;
      toggleSubscription(ctx.store, userId, ctx.target.ids);
    },
  };
}

export const SUBSCRIPTION_COMMANDS: readonly PropertyCommand[] = [entry(true), entry(false)];
