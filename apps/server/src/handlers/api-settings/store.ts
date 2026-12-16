// The `api_settings` row (SPEC-060 §6.1): one row, seeded by migration 0019, server-only.
import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { apiSettings } from '../../db/schema/index.js';

export interface ApiSettingsValue {
  readonly memberKeysEnabled: boolean;
}

/** Reads the row, locking it `FOR UPDATE` when `lock` is set (`apiSettings.update`, §4.6 rule 5). */
export async function readApiSettings(
  tx: Pick<NodePgDatabase, 'select'>,
  { lock = false }: { readonly lock?: boolean } = {},
): Promise<ApiSettingsValue> {
  const query = tx
    .select({ memberKeysEnabled: apiSettings.memberKeysEnabled })
    .from(apiSettings)
    .where(eq(apiSettings.id, 1));
  const [row] = await (lock ? query.for('update') : query);
  // The migration seeds the row and a CHECK keeps it the only one: missing is a broken database.
  if (row === undefined) throw new Error('The api_settings row is missing');
  return { memberKeysEnabled: row.memberKeysEnabled };
}
