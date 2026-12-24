// The API key requests (SPEC-060 §6.1; PLAN-060 S5). Keys are server-only: they never reach the
// replica, and `apiKey.create` answers with a secret that the mutation queue must never keep, so
// every request goes straight to `POST /api/ops/:name` (like the sessions list and the password
// change). Tests provide a fake through the context.
import type { KeyPermission } from '@surface/domain';
import {
  apiKeyCreate,
  apiKeyList,
  apiKeyListWorkspace,
  apiKeyRevoke,
  apiSettingsGet,
  apiSettingsUpdate,
  LIST_LIMIT_MAX,
  type ApiKeySchema,
  type WorkspaceApiKeySchema,
} from '@surface/operations';
import { createContext, useContext } from 'react';
import type { z } from 'zod';
import { csrfFetch, type FetchLike } from '../../app/http.js';
import { postOperation, type OperationAnswer } from '../files/operation.js';

export type ApiKey = z.output<typeof ApiKeySchema>;
export type WorkspaceApiKey = z.output<typeof WorkspaceApiKeySchema>;
export type ApiSettings = {
  readonly memberKeysEnabled: boolean;
  /** `Workspace.mcpEnabled`: the Admin's MCP switch (SPEC-061 §3.3). */
  readonly mcpEnabled: boolean;
  /** `MCP_ENABLED`: false when the server's configuration turns MCP off. */
  readonly mcpAvailable: boolean;
};

/** The most keys a list shows. A person has at most 50 (SPEC-060 §4.1); the workspace list may have more. */
export const KEYS_PAGE = LIST_LIMIT_MAX;

/** SPEC-060 §7: the answer to a create whose response was lost, because the secret can't be shown again. */
export const UNCONFIRMED_KEY =
  "We couldn't confirm the key was created. Check the list, revoke it if it's there, then try again.";

export type CreateKeyInput = {
  readonly name: string;
  /** `'full'` for full access, else one or more permissions. */
  readonly permissions: 'full' | readonly KeyPermission[];
  readonly allowDestructive: boolean;
  /** Team ids; absent for "All teams you can access". */
  readonly teams?: readonly string[];
  readonly currentPassword: string;
};

export type CreateKeyField =
  'name' | 'permissions' | 'allowDestructive' | 'teams' | 'currentPassword';

export type CreateKeyAnswer =
  | { readonly ok: true; readonly key: ApiKey; readonly secret: string }
  | {
      readonly ok: false;
      readonly message: string;
      /** The field the refusal is about, shown under it. */
      readonly field?: CreateKeyField;
      /** The request may have succeeded: the key could be in the list (E11). */
      readonly unconfirmed?: boolean;
    };

export interface ApiKeysApi {
  /** Your active keys, newest first. */
  list(): Promise<OperationAnswer<{ keys: ApiKey[]; more: boolean }>>;
  /** Every active key in the workspace, with its owner. Admins only. */
  workspaceKeys(): Promise<OperationAnswer<{ keys: WorkspaceApiKey[]; more: boolean }>>;
  create(input: CreateKeyInput): Promise<CreateKeyAnswer>;
  revoke(keyId: string): Promise<OperationAnswer<ApiKey>>;
  settings(): Promise<OperationAnswer<ApiSettings>>;
  setMemberKeysEnabled(enabled: boolean): Promise<OperationAnswer<ApiSettings>>;
  setMcpEnabled(enabled: boolean): Promise<OperationAnswer<ApiSettings>>;
}

const CREATE_FIELDS: readonly CreateKeyField[] = [
  'name',
  'permissions',
  'allowDestructive',
  'teams',
  'currentPassword',
];

export function httpApiKeysApi(fetchFn: FetchLike, cookies: () => string): ApiKeysApi {
  const send = csrfFetch(fetchFn, cookies);
  return {
    async list() {
      const answer = await postOperation(send, apiKeyList, { limit: KEYS_PAGE });
      return answer.ok
        ? {
            ok: true,
            result: { keys: answer.result.nodes, more: answer.result.pageInfo.hasNextPage },
          }
        : answer;
    },
    async workspaceKeys() {
      const answer = await postOperation(send, apiKeyListWorkspace, { limit: KEYS_PAGE });
      return answer.ok
        ? {
            ok: true,
            result: { keys: answer.result.nodes, more: answer.result.pageInfo.hasNextPage },
          }
        : answer;
    },
    async create(input) {
      const answer = await postOperation(send, apiKeyCreate, {
        name: input.name,
        permissions: input.permissions === 'full' ? 'full' : [...input.permissions],
        allowDestructive: input.allowDestructive,
        ...(input.teams === undefined ? {} : { teams: [...input.teams] }),
        currentPassword: input.currentPassword,
      });
      if (answer.ok) return { ok: true, key: answer.result.key, secret: answer.result.secret };
      // No answer, or one that can't be read: the key may exist, and its secret is gone (E11).
      if (answer.code === 'UNREACHABLE') {
        return { ok: false, message: UNCONFIRMED_KEY, unconfirmed: true };
      }
      const field = CREATE_FIELDS.find((name) => name === answer.field);
      return { ok: false, message: answer.message, ...(field === undefined ? {} : { field }) };
    },
    revoke: (keyId) => postOperation(send, apiKeyRevoke, { key: keyId }),
    settings: () => postOperation(send, apiSettingsGet, {}),
    setMemberKeysEnabled: (enabled) =>
      postOperation(send, apiSettingsUpdate, { memberKeysEnabled: enabled }),
    setMcpEnabled: (enabled) => postOperation(send, apiSettingsUpdate, { mcpEnabled: enabled }),
  };
}

export const ApiKeysApiContext = createContext<ApiKeysApi | null>(null);

// Built on first use, so rendering in tests never touches `window`.
let cached: ApiKeysApi | undefined;
const browserApi = (): ApiKeysApi =>
  (cached ??= httpApiKeysApi(
    (url, init) => window.fetch(url, init),
    () => document.cookie,
  ));
const lazyBrowserApi: ApiKeysApi = {
  list: () => browserApi().list(),
  workspaceKeys: () => browserApi().workspaceKeys(),
  create: (input) => browserApi().create(input),
  revoke: (keyId) => browserApi().revoke(keyId),
  settings: () => browserApi().settings(),
  setMemberKeysEnabled: (enabled) => browserApi().setMemberKeysEnabled(enabled),
  setMcpEnabled: (enabled) => browserApi().setMcpEnabled(enabled),
};

export function useApiKeysApi(): ApiKeysApi {
  return useContext(ApiKeysApiContext) ?? lazyBrowserApi;
}
