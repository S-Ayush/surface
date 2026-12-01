/** `PreferenceAccess` over the operation's Postgres transaction, and how a target becomes a key. */
import { preferenceColumns, type PreferenceKey } from '@surface/domain/model';
import { and, desc, eq, ne } from 'drizzle-orm';
import { viewPreferences } from '../../db/schema/index.js';
import type { HandlerContext } from '../../executor/context.js';
import { targetLockAccess } from '../personal/lock-target.js';
import type { PreferenceAccess } from './core.js';

export function preferenceAccess(ctx: Pick<HandlerContext, 'tx'>): PreferenceAccess {
  const { tx } = ctx;
  return {
    ...targetLockAccess(ctx),
    async find(userId, key: PreferenceKey) {
      // The target decides which columns are set (the table's CHECK), so match on those: the
      // partial unique index of the target makes this one row at most.
      const c = preferenceColumns(key);
      const [row] = await tx
        .select({ id: viewPreferences.id })
        .from(viewPreferences)
        .where(
          and(
            eq(viewPreferences.userId, userId),
            eq(viewPreferences.target, c.target),
            c.teamId === null ? undefined : eq(viewPreferences.teamId, c.teamId),
            c.viewId === null ? undefined : eq(viewPreferences.viewId, c.viewId),
            c.labelId === null ? undefined : eq(viewPreferences.labelId, c.labelId),
            c.tab === null ? undefined : eq(viewPreferences.tab, c.tab),
          ),
        );
      return row;
    },
    async beyond(userId, exceptId, keep) {
      // Newest first, so everything past `keep` is the oldest (`updatedAt`, then id): the same
      // order as `preferencesToEvict`, which the client's `optimistic` uses.
      const rows = await tx
        .select({ id: viewPreferences.id })
        .from(viewPreferences)
        .where(and(eq(viewPreferences.userId, userId), ne(viewPreferences.id, exceptId)))
        .orderBy(desc(viewPreferences.updatedAt), desc(viewPreferences.id))
        .offset(keep);
      return rows.map((row) => row.id);
    },
  };
}
