// The API key lists (SPEC-060 §3.1, §3.2, §3.3, §7; PLAN-060 S5), apart from React so they test
// without a browser. Keys aren't in the replica: the list is read with `apiKey.list` (yours) or
// `apiKey.listWorkspace` (Admins) when the screen opens and after each change, and a revoke asks
// the server and then reloads, like the sessions list.
import type { KeyPermission } from '@surface/domain';
import type { OperationAnswer } from '../files/operation.js';
import type { ApiKey, ApiSettings } from './api-keys-api.js';

export type KeysView<K> = {
  readonly loading: boolean;
  readonly keys: readonly K[];
  readonly more: boolean;
  readonly error: string | null;
  /** The key being revoked. */
  readonly revoking: string | null;
  /** Whether Members may create keys; null until it is known (the Security page only). */
  readonly memberKeysEnabled: boolean | null;
};

export function keysLoading<K>(): KeysView<K> {
  return {
    loading: true,
    keys: [],
    more: false,
    error: null,
    revoking: null,
    memberKeysEnabled: null,
  };
}

export type KeysSource<K> = {
  load(): Promise<OperationAnswer<{ keys: K[]; more: boolean }>>;
  revoke(keyId: string): Promise<OperationAnswer<unknown>>;
  /** Given on the Security page, which needs to know whether Members may create keys. */
  settings?(): Promise<OperationAnswer<ApiSettings>>;
};

export class KeysFlow<K extends { readonly id: string }> {
  #view: KeysView<K> = keysLoading<K>();
  /** Only the newest load shows: an older answer arriving late is dropped. */
  #loads = 0;

  constructor(
    private readonly source: KeysSource<K>,
    private readonly onView: (view: KeysView<K>) => void,
  ) {}

  get view(): KeysView<K> {
    return this.#view;
  }

  async load(): Promise<void> {
    const load = ++this.#loads;
    this.#show({ ...this.#view, loading: true });
    const [answer, settings] = await Promise.all([
      this.source.load(),
      this.source.settings?.() ?? Promise.resolve(undefined),
    ]);
    if (load !== this.#loads) return;
    const memberKeysEnabled = settings?.ok === true ? settings.result.memberKeysEnabled : null;
    this.#show(
      answer.ok
        ? {
            ...this.#view,
            loading: false,
            ...answer.result,
            error: null,
            memberKeysEnabled: memberKeysEnabled ?? this.#view.memberKeysEnabled,
          }
        : { ...this.#view, loading: false, error: answer.message },
    );
  }

  /** Revokes one key; one at a time, so a double click sends one request. */
  async revoke(keyId: string): Promise<void> {
    if (this.#view.revoking !== null) return;
    this.#show({ ...this.#view, revoking: keyId, error: null });
    const answer = await this.source.revoke(keyId);
    // Reload first: a successful reload clears errors, and a refusal must stay shown.
    await this.load();
    this.#show({
      ...this.#view,
      revoking: null,
      error: answer.ok ? this.#view.error : answer.message,
    });
  }

  #show(view: KeysView<K>): void {
    this.#view = view;
    this.onView(view);
  }
}

const PERMISSION_LABELS: Readonly<Record<KeyPermission, string>> = {
  read: 'Read',
  write: 'Write',
  admin: 'Admin',
  create_issues: 'Create issues',
  create_comments: 'Create comments',
};

export const permissionLabel = (permission: KeyPermission): string => PERMISSION_LABELS[permission];

/** "Full access", or the permissions in the order the dialog lists them. */
export function permissionsText(permissions: ApiKey['permissions']): string {
  if (permissions === 'full') return 'Full access';
  const order = Object.keys(PERMISSION_LABELS);
  return [...permissions]
    .sort((a, b) => order.indexOf(a) - order.indexOf(b))
    .map(permissionLabel)
    .join(', ');
}

/**
 * "All teams", or the keys of the teams the key is limited to that you can see. A key whose teams
 * you can't see says only that it is limited: there is no count of hidden teams (SPEC-060 §5.1).
 */
export function teamAccessText(
  key: Pick<ApiKey, 'teamAccess' | 'teamIds'>,
  teamKeys: ReadonlyMap<string, string>,
): string {
  if (key.teamAccess === 'all') return 'All teams';
  const names = key.teamIds.flatMap((id) => {
    const teamKey = teamKeys.get(id);
    return teamKey === undefined ? [] : [teamKey];
  });
  return names.length === 0 ? 'Selected teams' : names.sort().join(', ');
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "Never used", "Used just now", "Used 5 minutes ago", …, then the date. */
export function lastUsedText(lastUsedAt: string | null, now: Date): string {
  if (lastUsedAt === null) return 'Never used';
  const at = new Date(lastUsedAt);
  const ago = now.getTime() - at.getTime();
  if (ago < 2 * MINUTE) return 'Used just now';
  const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (ago < HOUR) return `Used ${relative.format(-Math.floor(ago / MINUTE), 'minute')}`;
  if (ago < DAY) return `Used ${relative.format(-Math.floor(ago / HOUR), 'hour')}`;
  if (ago < 7 * DAY) return `Used ${relative.format(-Math.floor(ago / DAY), 'day')}`;
  return `Used on ${shortDate(at)}`;
}

export function createdText(createdAt: string): string {
  return `Created ${shortDate(new Date(createdAt))}`;
}

function shortDate(at: Date): string {
  return new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', year: 'numeric' }).format(
    at,
  );
}

/** One key's meta line: prefix, what it can do, which teams, when made and last used. */
export function keyMetaText(key: ApiKey, teamKeys: ReadonlyMap<string, string>, now: Date): string {
  return [
    `${key.prefix}…`,
    permissionsText(key.permissions) +
      (key.allowDestructive ? ' · Destructive actions allowed' : ''),
    teamAccessText(key, teamKeys),
    createdText(key.createdAt),
    lastUsedText(key.lastUsedAt, now),
  ].join(' · ');
}

/** The confirmation's text (SPEC-060 §3.2). */
export const revokeQuestion = (name: string): string => `Revoke "${name}"?`;
export const REVOKE_WARNING = 'Anything using this key will stop working.';

export const EMPTY_KEYS_TEXT =
  'No API keys. Create one to use Surface from scripts and AI clients.';
export const MEMBER_KEYS_OFF_TEXT = 'An Admin has turned off API keys for Members.';

/**
 * Whether the New API key dialog may be open, and whether a request for it (the button, or
 * "Create API key…" in the command menu) is dropped. The setting that decides if Members may
 * create keys loads with the list, so a request waits for it (`settled`), and one that can't be
 * met is dropped, never shown later.
 */
export function keyDialogState(state: {
  readonly requested: boolean;
  readonly settled: boolean;
  readonly canCreate: boolean;
  readonly online: boolean;
}): { readonly open: boolean; readonly drop: boolean } {
  const refused = (state.settled && !state.canCreate) || !state.online;
  return {
    open: state.requested && state.settled && !refused,
    drop: state.requested && refused,
  };
}
