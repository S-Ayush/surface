// The `api_settings` row (SPEC-060 §6.1): one row, seeded by migration 0019, server-only. With
// PLAN-061 S2 it also reads `Workspace.mcpEnabled`, the synced field behind the MCP switch
// (SPEC-061 §4.2), so there is one source of truth for it.
import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { apiSettings, workspace } from '../../db/schema/index.js';

export interface ApiSettingsValue {
  readonly memberKeysEnabled: boolean;
  readonly mcpEnabled: boolean;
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
  // The workspace row is only read here: `apiSettings.update` locks it itself when MCP changes.
  const flag = await readWorkspaceMcp(tx);
  return { memberKeysEnabled: row.memberKeysEnabled, mcpEnabled: flag.mcpEnabled };
}

/**
 * `Workspace.mcpEnabled` and the workspace's id (INV-01: there is exactly one). Locked
 * `FOR NO KEY UPDATE` when `lock` is set, after the settings row (SPEC-061 §4.2, lock order).
 */
export async function readWorkspaceMcp(
  tx: Pick<NodePgDatabase, 'select'>,
  { lock = false }: { readonly lock?: boolean } = {},
): Promise<{ readonly id: string; readonly mcpEnabled: boolean }> {
  const query = tx
    .select({ id: workspace.id, mcpEnabled: workspace.mcpEnabled })
    .from(workspace)
    .limit(1);
  const [row] = await (lock ? query.for('no key update') : query);
  if (row === undefined) throw new Error('The workspace is missing');
  return row;
}
