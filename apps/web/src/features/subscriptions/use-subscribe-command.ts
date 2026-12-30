// `Shift+S` on the open issue, the focused row or the selection (SPEC-040 §7).
import { useApp } from '../../app/context.js';
import { useCommand } from '../../shortcuts/ShortcutProvider.js';
import { subscriptionPlan, toggleSubscription } from './subscription.js';

export function useSubscribeCommand(ids: () => readonly string[]): void {
  const app = useApp();
  useCommand(
    'issue:subscribe',
    () => {
      const store = app.readyStore;
      const userId = app.session?.userId;
      if (store !== null && userId !== undefined) toggleSubscription(store, userId, ids());
    },
    {
      when: () => {
        const store = app.readyStore;
        const userId = app.session?.userId;
        return (
          store !== null &&
          userId !== undefined &&
          subscriptionPlan(store.pool, userId, ids()) !== undefined
        );
      },
    },
  );
}
