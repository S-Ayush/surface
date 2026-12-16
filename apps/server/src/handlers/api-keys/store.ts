// The one SQL statement of `apiKey.revoke` (SPEC-060 §4.6 rule 6), apart from its handler so a
// test can pin the exact text. Bulk revokes (a reset, a password change) are
// `revokeUserApiKeys` in `auth/api-keys.ts`.
import { and, eq, isNull } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { apiKeys } from '../../db/schema/index.js';
import type { ApiKeyRow } from './shared.js';

/**
 * Revokes one key with a single statement and returns it, or `undefined` when it was already
 * revoked (by anyone, including a call that ran at the same time: under READ COMMITTED the
 * `WHERE` is checked again on the newest version of the row after a wait, so exactly one call
 * changes it). Never touches `revoked_at` of a revoked key. It needs no lock of its own on `users`.
 */
export async function revokeOneApiKey(
  tx: Pick<NodePgDatabase, 'update'>,
  id: string,
  { at, revokedById }: { readonly at: Date; readonly revokedById: string },
): Promise<ApiKeyRow | undefined> {
  const [row] = await tx
    .update(apiKeys)
    .set({ revokedAt: at, revokedById })
    .where(and(eq(apiKeys.id, id), isNull(apiKeys.revokedAt)))
    .returning();
  return row;
}
