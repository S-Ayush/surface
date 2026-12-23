/**
 * Personal API keys and their settings (SPEC-060 §4.1, §5.1, §6.1; PLAN-060 S3b; ADR-0032).
 *
 * - Keys are **server-only**: read through these operations and never synced. Domain `platform`.
 * - `apiKey.*` and `apiSettings.update` are **session-only** (SPEC-060 §5.2): no key may create a
 *   stronger key, find others or turn them off. `apiSettings.get` may be read by a key that can read.
 * - `apiKey.create` has `ui` ("Create API key…", which opens Settings → Security with its dialog)
 *   and an `optimistic` that predicts nothing: keys never reach the replica (PLAN-060 S5).
 * - Only `memberKeysEnabled` is a setting here. PLAN-061 S2 adds the MCP fields.
 */
import { ApiKeyRef, KEY_PERMISSIONS, PASSWORD_MAX_LENGTH, TeamRef } from '@surface/domain';
import { z } from 'zod';
import { defineOperation } from '../define.js';
import { connectionOf, listInput } from '../list.js';
import { Timestamp } from './shared.js';

/** SPEC-060 §3.1: 1–64 characters after trimming. */
export const API_KEY_NAME_MAX = 64;
/** SPEC-060 §4.1: at most 50 active keys per person. */
export const API_KEYS_MAX_ACTIVE = 50;
/** SPEC-060 §3.1: at least one team, at most 50. */
export const API_KEY_TEAMS_MAX = 50;

/** Its current value must match the seed fixture's credential (server `test/seed.ts`). */
const EXAMPLE_CURRENT_PASSWORD = 'seed-password-not-secret';
/** The seed fixture's key of its actor (server `test/seed.ts`): `apiKey.revoke`'s example. */
const EXAMPLE_API_KEY_ID = '01930000-0000-7000-8000-000000000a01';

const KeyName = z
  .string()
  .trim()
  .min(1, 'API key name is required, like Deploy script')
  .max(API_KEY_NAME_MAX, `API key name must be ${API_KEY_NAME_MAX} characters or fewer`);

/** Never echoes the rejected value: the lists are small, and a message never quotes input. */
const PermissionList = z
  .array(z.enum(KEY_PERMISSIONS))
  .min(1, 'Choose at least one permission, or "full" for full access')
  .max(KEY_PERMISSIONS.length)
  .superRefine((list, ctx) => {
    if (new Set(list).size !== list.length) {
      ctx.addIssue({ code: 'custom', message: 'Choose each permission once' });
    }
  });

/** What an output says about a key's permissions: `"full"` for full access, else the list. */
const OutputPermissions = z.union([z.literal('full'), z.array(z.enum(KEY_PERMISSIONS))]);

/**
 * A key as people see it (SPEC-060 §6.1). Never the hash or the secret. `teamIds` lists only the
 * teams **the caller** can see, and is empty for a key for every team; there is no count of
 * hidden teams (§5.1).
 */
export const ApiKeySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  /** `sfc_` and the first 4 characters of the secret. Display only. */
  prefix: z.string(),
  permissions: OutputPermissions,
  allowDestructive: z.boolean(),
  teamAccess: z.enum(['all', 'limited']),
  teamIds: z.array(z.uuid()),
  createdAt: Timestamp,
  lastUsedAt: Timestamp.nullable(),
  revokedAt: Timestamp.nullable(),
});

/** A key in the Admins' list, with its owner. */
export const WorkspaceApiKeySchema = ApiKeySchema.extend({
  owner: z.object({ id: z.uuid(), name: z.string() }),
});

export const ApiSettingsSchema = z.object({
  /** "Members can create API keys" (SPEC-060 Q2). Never applies to Admins. */
  memberKeysEnabled: z.boolean(),
  /** "MCP is on for this workspace" (`Workspace.mcpEnabled`, SPEC-061 §4.2). */
  mcpEnabled: z.boolean(),
  /** Whether the server has MCP at all (`MCP_ENABLED`). When false the switch has no effect. */
  mcpAvailable: z.boolean(),
});

export const apiKeyCreate = defineOperation({
  name: 'apiKey.create',
  kind: 'mutation',
  domain: 'platform',
  summary: 'Create an API key',
  description:
    'Creates a personal API key and returns its secret once: copy it now. Needs your current password. permissions is "full" or a list of read, write, admin, create_issues and create_comments (default read). teams limits it to some teams (default all). allowDestructive needs full access, write or admin.',
  keywords: ['create api key', 'new api key', 'personal access token', 'generate api token'],
  input: z
    .object({
      name: KeyName,
      permissions: z.union([z.literal('full'), PermissionList]).default(['read']),
      allowDestructive: z.boolean().default(false),
      teams: z
        .array(TeamRef)
        .min(1, 'Choose at least one team, or leave teams out for all teams')
        .max(API_KEY_TEAMS_MAX, `Choose ${API_KEY_TEAMS_MAX} teams or fewer`)
        .optional(),
      currentPassword: z.string().max(PASSWORD_MAX_LENGTH * 2),
    })
    .superRefine((input, ctx) => {
      // SPEC-060 §4.1 (and the table's CHECK): only full access, Write or Admin may be destructive.
      const canWrite =
        input.permissions === 'full' ||
        input.permissions.includes('write') ||
        input.permissions.includes('admin');
      if (input.allowDestructive && !canWrite) {
        ctx.addIssue({
          code: 'custom',
          path: ['allowDestructive'],
          message: 'Destructive actions need full access, Write or Admin. Add one, or turn it off',
        });
      }
    }),
  output: z.object({
    key: ApiKeySchema,
    /** The whole token, `sfc_` and 43 characters. Shown once: only its hash is stored. */
    secret: z.string(),
  }),
  permission: (p) => p.any(),
  destructive: false,
  // SPEC-060 §5.2: a key must not create a stronger key.
  sessionOnly: true,
  secretOutput: {
    replayMessage:
      'This API key was already created, and it is shown only once. Revoke it and create a new one.',
  },
  examples: [
    {
      name: 'Deploy script',
      permissions: ['read'],
      teams: ['ENG'],
      currentPassword: EXAMPLE_CURRENT_PASSWORD,
    },
  ],
  ui: { title: 'Create API key…', icon: 'key-round', contexts: ['global'], shortcut: null },
  // Keys never reach the replica, so there is nothing to predict (SPEC-060 §6.1, SPEC-001 D6).
  optimistic: () => undefined,
});

export const apiKeyList = defineOperation({
  name: 'apiKey.list',
  kind: 'query',
  domain: 'platform',
  summary: 'List your API keys',
  description:
    'Lists your active API keys, newest first: name, prefix, permissions, team access and last use. The secret is never shown. Filter by permissions, createdAt or lastUsedAt; sort by createdAt (default) or lastUsedAt.',
  keywords: ['list api keys', 'my api keys', 'personal access tokens', 'show api tokens'],
  input: z.object({ ...listInput }),
  output: connectionOf(ApiKeySchema),
  permission: (p) => p.any(),
  destructive: false,
  // SPEC-060 §5.2: a key must not find other keys.
  sessionOnly: true,
  examples: [{}],
});

export const apiKeyListWorkspace = defineOperation({
  name: 'apiKey.listWorkspace',
  kind: 'query',
  domain: 'platform',
  summary: 'List every API key in the workspace',
  description:
    'Lists everyone’s active API keys, newest first, each with its owner. Filter by userId, permissions, createdAt or lastUsedAt; sort by createdAt (default) or lastUsedAt. Teams you can’t see are left out. Admins only.',
  keywords: ['list all api keys', 'workspace api keys', 'audit api keys', 'who has api keys'],
  input: z.object({ ...listInput }),
  output: connectionOf(WorkspaceApiKeySchema),
  permission: (p) => p.admin(),
  destructive: false,
  // SPEC-060 §5.2: a key must not find other keys.
  sessionOnly: true,
  examples: [{}, { filter: { field: 'permissions', op: 'contains', value: 'read' } }],
});

export const apiKeyRevoke = defineOperation({
  name: 'apiKey.revoke',
  kind: 'mutation',
  domain: 'platform',
  summary: 'Revoke an API key',
  description:
    'Stops an API key working from its next request. Revoking can’t be undone. Revoking a revoked key changes nothing. Takes a key id from apiKey.list. You can revoke your own keys; Admins can revoke anyone’s.',
  keywords: ['revoke api key', 'delete api key', 'disable api token', 'turn off api key'],
  input: z.object({ key: ApiKeyRef }),
  output: ApiKeySchema,
  permission: (p, refs) => p.owner(refs['key'], 'userId') || p.admin(),
  destructive: false,
  // SPEC-060 §5.2: a key must not disable keys.
  sessionOnly: true,
  examples: [{ key: EXAMPLE_API_KEY_ID }],
});

export const apiSettingsGet = defineOperation({
  name: 'apiSettings.get',
  kind: 'query',
  domain: 'platform',
  summary: 'Get the API settings',
  description:
    'Returns the workspace’s API settings: whether Members can create API keys (memberKeysEnabled), whether MCP is turned on for the workspace (mcpEnabled) and whether the server offers MCP at all (mcpAvailable). Anyone signed in may read them, and so may a key that can read.',
  keywords: ['api settings', 'can members create api keys', 'member api keys setting'],
  input: z.object({}),
  output: ApiSettingsSchema,
  permission: (p) => p.any(),
  destructive: false,
  examples: [{}],
});

export const apiSettingsUpdate = defineOperation({
  name: 'apiSettings.update',
  kind: 'mutation',
  domain: 'platform',
  summary: 'Change the API settings',
  description:
    'Turns Members creating API keys on or off (memberKeysEnabled) and MCP on or off for the workspace (mcpEnabled). The first never applies to Admins, and keys that already exist keep working until someone revokes them. Turning MCP off leaves the API working. Only the given fields change. Admins only.',
  keywords: ['api settings', 'member api keys', 'allow members api keys', 'disable api keys'],
  input: z.object({
    memberKeysEnabled: z.boolean().optional(),
    mcpEnabled: z.boolean().optional(),
  }),
  output: ApiSettingsSchema,
  permission: (p) => p.admin(),
  destructive: false,
  // SPEC-060 §5.2: security settings.
  sessionOnly: true,
  examples: [{ memberKeysEnabled: false }],
});
