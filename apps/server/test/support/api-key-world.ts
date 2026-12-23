/**
 * A stand-in Postgres for the API key handlers' unit tests (PLAN-060 S3b; no Docker). Drizzle
 * builds the real SQL and the real error wrapping; this connection records every statement, in
 * order, with its parameters, and answers each from a small in-memory world. A statement it
 * doesn't know fails the test, so a new query can't slip in unnoticed.
 *
 * It proves the **order and the text** of the statements. It can't prove that a lock works:
 * that is `api-key-races.int.test.ts` (AC-21).
 */
import { randomUUID } from 'node:crypto';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';

export type Obj = Record<string, unknown>;

/** What `insertedValues()` holds for a column the insert left out (the SQL says `default`). */
export const DEFAULT = '<default>';

export interface Statement {
  /** A short tag of what the statement is, in the order it was sent. */
  readonly step: string;
  readonly text: string;
  readonly params: unknown[];
}

export interface KeyRowDb {
  id: string;
  user_id: string;
  name: string;
  prefix: string;
  key_hash: string;
  permissions: string[] | null;
  allow_destructive: boolean;
  team_ids: string[] | null;
  created_at: Date;
  last_used_at: Date | null;
  revoked_at: Date | null;
  revoked_by_id: string | null;
}

export interface World {
  /** What `FOR NO KEY UPDATE` on the user row finds. False: the row is gone. */
  userExists: boolean;
  sessionLive: boolean;
  /** The owner's row as read **after** the lock. */
  user: { role: 'admin' | 'member'; active: boolean } | undefined;
  memberKeysEnabled: boolean;
  /** `Workspace.mcpEnabled` (SPEC-061 §4.2). */
  mcpEnabled: boolean;
  /** How many active keys the owner has, for the count. */
  activeKeys: number;
  passwordHash: string | undefined;
  /** Team ids the caller can see (the `teams` read of `visibleTeamIds`). */
  visibleTeams: string[];
  /** Rows of `api_keys` for lists, revokes and reads. */
  keys: KeyRowDb[];
  /** Users, for the Admin's list. */
  users: { id: string; name: string }[];
  /** Rejects the insert of a key with this error, as Postgres would. */
  insertFails: Error | undefined;
  /** Runs before a statement is answered: a test uses it to change the world mid-request. */
  before: ((step: string) => void) | undefined;
}

export function newWorld(overrides: Partial<World> = {}): World {
  return {
    userExists: true,
    sessionLive: true,
    user: { role: 'admin', active: true },
    memberKeysEnabled: true,
    mcpEnabled: true,
    activeKeys: 0,
    passwordHash: undefined,
    visibleTeams: [],
    keys: [],
    users: [],
    insertFails: undefined,
    before: undefined,
    ...overrides,
  };
}

export interface Fake {
  readonly db: NodePgDatabase;
  readonly world: World;
  readonly statements: Statement[];
  readonly steps: () => string[];
  /** The parameters of the last `insert into "api_keys"`, by column. */
  readonly insertedValues: () => Obj | undefined;
}

/** `"t"."c"` or `"c"` items of a select or returning list. */
function columnsOf(list: string): { table: string | undefined; column: string }[] {
  return list.split(/,\s*(?=")/).map((item) => {
    const names = [...item.matchAll(/"(\w+)"/g)].map((m) => m[1] ?? '');
    const column = names.at(-1) ?? item.trim();
    return { table: names.length > 1 ? names.at(-2) : undefined, column };
  });
}

function pgArray(value: unknown): unknown {
  if (typeof value !== 'string' || !value.startsWith('{')) return value;
  const inner = value.slice(1, -1);
  return inner === '' ? [] : inner.split(',').map((v) => v.replace(/^"|"$/g, ''));
}

export function fakePg(world: World): Fake {
  const statements: Statement[] = [];
  let inserted: Obj | undefined;

  const answer = (text: string, params: unknown[], arrayMode: boolean) => {
    const rows = (objects: Obj[], list?: string): { rows: unknown[]; rowCount: number } => {
      if (!arrayMode) return { rows: objects, rowCount: objects.length };
      const cols = columnsOf(list ?? '');
      return {
        rows: objects.map((o) =>
          cols.map(
            (c) =>
              (c.table === undefined
                ? o[c.column]
                : (o[`${c.table}.${c.column}`] ?? o[c.column])) ?? null,
          ),
        ),
        rowCount: objects.length,
      };
    };
    const lower = text.toLowerCase();
    const listOf = (re: RegExp) => re.exec(text)?.[1] ?? '';
    const tag = (step: string) => {
      statements.push({ step, text, params });
      world.before?.(step);
    };
    if (/^(begin|commit|rollback|savepoint|release)/i.test(text)) return rows([]);
    if (/from users where id = \$1 for no key update/i.test(text)) {
      tag('lock user');
      return rows(world.userExists ? [{ locked: 1 }] : []);
    }
    if (/^select id from sessions where/i.test(text)) {
      tag('read session');
      return rows(world.sessionLive ? [{ id: params[0] }] : []);
    }
    if (/^select role, active from users/i.test(text)) {
      tag('read user state');
      return rows(world.user === undefined ? [] : [world.user]);
    }
    if (/from api_settings where id = 1 for share/i.test(lower)) {
      tag('lock settings share');
      return rows([{ member_keys_enabled: world.memberKeysEnabled }]);
    }
    if (/^select count\(\*\) as n from api_keys/i.test(text)) {
      tag('count keys');
      return rows([{ n: String(world.activeKeys) }]);
    }
    if (/^select .* from "user_credentials"/i.test(text)) {
      tag(/ for update$/.test(lower) ? 'read credentials (for update)' : 'read credentials');
      return rows(
        world.passwordHash === undefined ? [] : [{ password_hash: world.passwordHash }],
        listOf(/^select (.*?) from/i),
      );
    }
    if (/^select .* from "api_settings"/i.test(text)) {
      tag(/ for update$/.test(lower) ? 'lock settings update' : 'read settings');
      return rows(
        [{ member_keys_enabled: world.memberKeysEnabled }],
        listOf(/^select (.*?) from/i),
      );
    }
    if (/^select .* from "workspace"/i.test(text)) {
      tag(/ for no key update$/.test(lower) ? 'lock workspace' : 'read workspace');
      return rows(
        [{ id: WORKSPACE_ID, mcp_enabled: world.mcpEnabled }],
        listOf(/^select (.*?) from/i),
      );
    }
    if (/^update "api_settings"/i.test(text)) {
      tag('update settings');
      world.memberKeysEnabled = params[0] as boolean;
      return rows([]);
    }
    if (/^select .* from "teams"/i.test(text)) {
      tag('read teams');
      return rows(
        world.visibleTeams.map((id) => ({ id })),
        listOf(/^select (.*?) from/i),
      );
    }
    if (/^insert into "api_keys"/i.test(text)) {
      tag('insert key');
      if (world.insertFails !== undefined) return Promise.reject(world.insertFails);
      const m = /^insert into "api_keys" \((.*?)\) values \((.*?)\) returning (.*)$/is.exec(text);
      const columns = columnsOf(m?.[1] ?? '').map((c) => c.column);
      const tokens = (m?.[2] ?? '').split(', ');
      const values: Obj = {};
      columns.forEach((column, i) => {
        const token = tokens[i] ?? 'default';
        values[column] = token === 'default' ? DEFAULT : params[Number(token.slice(1)) - 1];
      });
      inserted = { ...values };
      const row: Obj = {
        last_used_at: null,
        revoked_at: null,
        revoked_by_id: null,
        ...Object.fromEntries(
          Object.entries(values).map(([c, v]) => [c, v === DEFAULT ? null : v]),
        ),
        permissions: pgArray(values['permissions'] === DEFAULT ? null : values['permissions']),
        team_ids: pgArray(values['team_ids'] === DEFAULT ? null : values['team_ids']),
      };
      return rows([row], m?.[3] ?? '');
    }
    if (/^update "api_keys"/i.test(text)) {
      tag('revoke key');
      const target = world.keys.find((k) => k.id === params[2]);
      if (target === undefined || target.revoked_at !== null)
        return rows([], listOf(/returning (.*)$/is));
      target.revoked_at = params[0] as Date;
      target.revoked_by_id = params[1] as string;
      return rows([{ ...target }], listOf(/returning (.*)$/is));
    }
    if (/^select .* from "api_keys"/i.test(text)) {
      tag('read keys');
      let found = world.keys.map((k) => ({
        ...k,
        ...Object.fromEntries(Object.entries(k).map(([c, v]) => [`api_keys.${c}`, v])),
        'users.name': world.users.find((u) => u.id === k.user_id)?.name ?? null,
      }));
      if (/"user_id" = \$1/.test(text)) found = found.filter((k) => k.user_id === params[0]);
      if (/"id" = \$1/.test(text) && !/"user_id" = \$1/.test(text)) {
        found = found.filter((k) => k.id === params[0]);
      }
      if (/"revoked_at" is null/i.test(text)) found = found.filter((k) => k.revoked_at === null);
      return rows(found, listOf(/^select (.*?) from/is));
    }
    throw new Error(`The fake database does not know this statement: ${text}`);
  };

  const client = {
    query(config: unknown, values?: unknown) {
      const text =
        typeof config === 'string' ? config : String((config as { text?: string }).text ?? '');
      const own =
        typeof config === 'object' && config !== null
          ? (config as { values?: unknown }).values
          : undefined;
      const params = Array.isArray(values) ? values : Array.isArray(own) ? own : [];
      const arrayMode =
        typeof config === 'object' && (config as { rowMode?: unknown }).rowMode === 'array';
      try {
        return Promise.resolve(answer(text.replace(/\s+/g, ' ').trim(), params, arrayMode));
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error(String(error)));
      }
    },
    release() {},
  };
  // Drizzle uses `query` only; pg's own overloads are more than a stand-in can match.
  const db = drizzle({ client: client as never, casing: 'snake_case' });
  return {
    db,
    world,
    statements,
    steps: () => statements.map((s) => s.step),
    insertedValues: () => inserted,
  };
}

/** The one workspace's id. */
export const WORKSPACE_ID = '0192f0c1-7e5a-7b3c-9d4e-1f2a3b4c5d70';

/** A made-up id for tests that need several. */
export const uuid = (): string => randomUUID();
