/**
 * Output shapes and list models of the API key operations (SPEC-060 §5.1, §6.1; PLAN-060 S3b).
 * Keys are server-only and few (at most 50 each), so lists read them whole and page in memory.
 */
import { defineFilterFields, KEY_PERMISSIONS, type KeyPermission } from '@surface/domain';
import type { ApiKeySchema, WorkspaceApiKeySchema } from '@surface/operations';
import type { z } from 'zod';
import type { AuditedApiKey } from '../../auth/audit.js';
import type { apiKeys } from '../../db/schema/index.js';
import { memoryPage, type MemoryListArgs, type MemoryListModel } from '../memory-list.js';

type ApiKeyOutput = z.input<typeof ApiKeySchema>;
type WorkspaceApiKeyOutput = z.input<typeof WorkspaceApiKeySchema>;

export type ApiKeyRow = typeof apiKeys.$inferSelect;

export function isKeyPermission(value: unknown): value is KeyPermission {
  return typeof value === 'string' && (KEY_PERMISSIONS as readonly string[]).includes(value);
}

/**
 * The key's permissions as stored: null is full access. A list with an unknown or repeated value,
 * or an empty one, **fails closed** (an error, so `INTERNAL`) instead of being read as more access
 * (PLAN-060 S2's note: `keyCannotRead` treats a malformed list as able to read). The table's
 * CHECK refuses these too; this is the second wall.
 */
export function keyPermissionsOf(row: Pick<ApiKeyRow, 'permissions'>): KeyPermission[] | null {
  const { permissions } = row;
  if (permissions === null) return null;
  const known = permissions.filter(isKeyPermission);
  if (
    known.length !== permissions.length ||
    known.length === 0 ||
    new Set(known).size !== known.length
  ) {
    throw new Error('A stored API key has malformed permissions');
  }
  return known;
}

/** What an audit line or an event may say about a key. Never the name, prefix, hash or secret. */
export function auditedKey(row: ApiKeyRow): AuditedApiKey {
  return {
    id: row.id,
    userId: row.userId,
    permissions: keyPermissionsOf(row),
    allowDestructive: row.allowDestructive,
  };
}

/**
 * The key as an operation answers it. `teamIds` holds only the teams in `visible` (the teams
 * **the caller** can see); a key for every team has none, and no count of hidden teams exists
 * (SPEC-060 §5.1).
 */
export function apiKeyOutput(row: ApiKeyRow, visible: ReadonlySet<string>): ApiKeyOutput {
  const permissions = keyPermissionsOf(row);
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    permissions: permissions === null ? 'full' : permissions,
    allowDestructive: row.allowDestructive,
    teamAccess: row.teamIds === null ? 'all' : 'limited',
    teamIds: row.teamIds === null ? [] : row.teamIds.filter((id) => visible.has(id)),
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt === null ? null : row.lastUsedAt.toISOString(),
    revokedAt: row.revokedAt === null ? null : row.revokedAt.toISOString(),
  };
}

/** Every team id the keys name: the input of `visibleTeamIds`. */
export function teamIdsOf(rows: readonly Pick<ApiKeyRow, 'teamIds'>[]): string[] {
  return [...new Set(rows.flatMap((row) => row.teamIds ?? []))];
}

// ---------------------------------------------------------------------------------------------
// Lists

/**
 * The fields a filter reads. `permissions` is text, `full` or the stored values joined by commas,
 * so `contains` finds one of them (no permission name contains another's). No filter or sort ever
 * reads `teamIds`, so filtering can't reveal a team the caller can't see (SPEC-060 §5.5 item 3).
 */
export const API_KEY_FILTER_FIELDS = defineFilterFields({
  permissions: { type: 'text' },
  createdAt: { type: 'instant' },
  lastUsedAt: { type: 'instant' },
});

export const WORKSPACE_API_KEY_FILTER_FIELDS = defineFilterFields({
  userId: { type: 'ref' },
  ...API_KEY_FILTER_FIELDS,
});

const ORDER_FIELDS = { createdAt: 'instant', lastUsedAt: 'instant' } as const;

const API_KEY_LIST: MemoryListModel = {
  noun: 'API keys',
  filterFields: API_KEY_FILTER_FIELDS,
  orderFields: ORDER_FIELDS,
  defaultOrder: { field: 'createdAt', direction: 'desc' },
};

const WORKSPACE_API_KEY_LIST: MemoryListModel = {
  ...API_KEY_LIST,
  filterFields: WORKSPACE_API_KEY_FILTER_FIELDS,
};

/** A key as the filter and the sort see it; `node` is what the caller gets. */
interface Listed<Node> {
  readonly id: string;
  readonly userId: string;
  readonly permissions: string;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
  readonly node: Node;
}

function listed<Node extends { readonly id: string }>(row: ApiKeyRow, node: Node): Listed<Node> {
  const permissions = keyPermissionsOf(row);
  return {
    id: row.id,
    userId: row.userId,
    permissions: permissions === null ? 'full' : permissions.join(','),
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt === null ? null : row.lastUsedAt.toISOString(),
    node,
  };
}

interface Page<Node> {
  nodes: Node[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

export function apiKeyPage(
  rows: readonly { readonly row: ApiKeyRow; readonly node: ApiKeyOutput }[],
  args: MemoryListArgs,
  context: { readonly now: Date; readonly me: string | null },
): Page<ApiKeyOutput> {
  const page = memoryPage(
    API_KEY_LIST,
    rows.map(({ row, node }) => listed(row, node)),
    args,
    context,
  );
  return { nodes: page.nodes.map((n) => n.node), pageInfo: page.pageInfo };
}

export function workspaceApiKeyPage(
  rows: readonly { readonly row: ApiKeyRow; readonly node: WorkspaceApiKeyOutput }[],
  args: MemoryListArgs,
  context: { readonly now: Date; readonly me: string | null },
): Page<WorkspaceApiKeyOutput> {
  const page = memoryPage(
    WORKSPACE_API_KEY_LIST,
    rows.map(({ row, node }) => listed(row, node)),
    args,
    context,
  );
  return { nodes: page.nodes.map((n) => n.node), pageInfo: page.pageInfo };
}
