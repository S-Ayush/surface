// What an entry says (SPEC-071 §7): one map from action to text. It is typed by `AuditAction`, so
// a new action doesn't compile without its sentence.
import { AUDIT_ACTIONS, type AuditAction, type AuditActorKind } from '@surface/domain';
import { registry, type AuditEntryOutput } from '@surface/operations';

export const HIDDEN_DETAILS = 'Details are hidden: private team.';

export const SOURCE_LABEL: Readonly<Record<AuditActorKind, string>> = {
  user: 'Web',
  anonymous: 'Web',
  api: 'API',
  mcp: 'MCP',
  system: 'System',
};

/** A name from the replica, for ids inside `data`. */
export type NameOfUser = (id: string) => string | undefined;

type Said = {
  readonly entry: AuditEntryOutput;
  readonly nameOf: NameOfUser;
};

const text = (entry: AuditEntryOutput, key: string): string | undefined => {
  const value = entry.data[key];
  return typeof value === 'string' ? value : undefined;
};

const label = ({ entry }: Said): string | undefined => entry.target?.label ?? undefined;

const who = ({ entry, nameOf }: Said): string => {
  const id = text(entry, 'userId');
  return (id === undefined ? undefined : nameOf(id)) ?? 'a member';
};

const self = ({ entry }: Said): boolean =>
  entry.actor !== null && text(entry, 'userId') === entry.actor.id;

const role = (value: string | undefined) => (value === 'admin' ? 'an Admin' : 'a Member');

/** A purged record has no row left to name it (§4.3). */
const purged = (said: Said, what: string): string =>
  `Permanently deleted ${label(said) ?? `${what === 'issue' ? 'an' : 'a'} ${what}`}`;

const keyed = (said: Said, verb: string): string => {
  const name = label(said);
  return name === undefined ? `${verb} an API key` : `${verb} the API key “${name}”`;
};

/** The event's name in the filter, and its sentence in a row. */
export const EVENTS: Readonly<
  Record<AuditAction, { readonly name: string; readonly say: (said: Said) => string }>
> = {
  'auth.login': { name: 'Signed in', say: () => 'Signed in' },
  'auth.login_failed': { name: 'Failed login', say: () => 'Failed login' },
  'auth.password_changed': { name: 'Password changed', say: () => 'Changed their password' },
  'auth.password_reset': { name: 'Password reset', say: () => 'Reset their password' },
  'auth.password_reset_failed': {
    name: 'Failed password reset',
    say: () => 'Failed password reset',
  },
  'auth.reset_link_created': {
    name: 'Reset link created',
    say: (s) => `Created a password reset link for ${label(s) ?? 'a member'}`,
  },
  'user.invited': {
    name: 'Member invited',
    say: (s) => `Invited ${label(s) ?? 'someone by link'}`,
  },
  'invite.revoked': {
    name: 'Invite revoked',
    say: (s) => {
      const to = label(s);
      return to === undefined ? 'Revoked an invite' : `Revoked the invite for ${to}`;
    },
  },
  'user.joined': { name: 'Member joined', say: () => 'Joined the workspace' },
  'user.role_changed': {
    name: 'Role changed',
    say: (s) => `Made ${label(s) ?? 'a member'} ${role(text(s.entry, 'to'))}`,
  },
  'user.deactivated': {
    name: 'Member deactivated',
    say: (s) => `Deactivated ${label(s) ?? 'a member'}`,
  },
  'user.reactivated': {
    name: 'Member reactivated',
    say: (s) => `Reactivated ${label(s) ?? 'a member'}`,
  },
  'team.privacy_changed': {
    name: 'Team privacy changed',
    say: (s) =>
      `Made ${label(s) ?? 'a team'} ${s.entry.data['private'] === false ? 'public' : 'private'}`,
  },
  'team.member_added': {
    name: 'Private team member added',
    say: (s) =>
      self(s) ? `Joined ${label(s) ?? 'a team'}` : `Added ${who(s)} to ${label(s) ?? 'a team'}`,
  },
  'team.member_removed': {
    name: 'Private team member removed',
    say: (s) =>
      self(s) ? `Left ${label(s) ?? 'a team'}` : `Removed ${who(s)} from ${label(s) ?? 'a team'}`,
  },
  'workspace.updated': {
    name: 'Workspace changed',
    say: ({ entry }) => {
      const changes = entry.data['changes'];
      const fields = Array.isArray(changes) ? changes.filter((c) => typeof c === 'string') : [];
      return fields.length === 0
        ? 'Changed the workspace'
        : `Changed the workspace ${fields.join(' and ')}`;
    },
  },
  'workspace.signup_policy_changed': {
    name: 'Sign-up policy changed',
    say: () => 'Changed who can sign up',
  },
  'api_key.created': { name: 'API key created', say: (s) => keyed(s, 'Created') },
  'api_key.revoked': { name: 'API key revoked', say: (s) => keyed(s, 'Revoked') },
  'api_settings.updated': { name: 'API settings changed', say: () => 'Changed the API settings' },
  'issue.purged': { name: 'Issue permanently deleted', say: (s) => purged(s, 'issue') },
  'project.purged': { name: 'Project permanently deleted', say: (s) => purged(s, 'project') },
  'document.purged': { name: 'Document permanently deleted', say: (s) => purged(s, 'document') },
  'issues.exported': { name: 'Issues exported', say: () => 'Exported issues' },
  'workspace.exported': { name: 'Workspace exported', say: () => 'Exported the workspace' },
  'issues.imported': { name: 'Issues imported', say: () => 'Imported issues' },
  'backup.restored': { name: 'Backup restored', say: () => 'Restored a backup' },
  'operation.executed': {
    name: 'Change by API or MCP',
    say: (s) => {
      const operation = text(s.entry, 'operation');
      if (operation === undefined) return 'Changed something';
      const summary = registry.get(operation)?.summary ?? operation;
      const on = label(s);
      return on === undefined ? summary : `${summary}: ${on}`;
    },
  },
};

const known = (action: string): AuditAction | undefined =>
  AUDIT_ACTIONS.find((candidate) => candidate === action);

/** The row's sentence. An action this build doesn't know shows its raw name (E-9). */
export function sentence(entry: AuditEntryOutput, nameOf: NameOfUser): string {
  const action = known(entry.action);
  if (action === undefined) return entry.action;
  return entry.detailHidden ? EVENTS[action].name : EVENTS[action].say({ entry, nameOf });
}

export function person(entry: AuditEntryOutput): string {
  if (entry.actor !== null) return entry.actor.name;
  return entry.actorKind === 'system' ? 'Surface' : 'Unknown';
}

const REASONS: Readonly<Record<string, string>> = {
  incorrect: 'Wrong password',
  invalid_link: 'Link expired or already used',
  password_reset: 'Password was reset',
  password_change: 'Password was changed',
};

/** The Details column: what the sentence leaves out. */
export function details(entry: AuditEntryOutput): string {
  if (entry.detailHidden) return HIDDEN_DETAILS;
  const parts: string[] = [];
  const reason = text(entry, 'reason');
  if (reason !== undefined && REASONS[reason] !== undefined) parts.push(REASONS[reason]);
  if (text(entry, 'method') === 'magic_link') parts.push('Login link');
  const from = text(entry, 'from');
  const to = text(entry, 'to');
  if (entry.action === 'user.role_changed' && from !== undefined && to !== undefined) {
    parts.push(`${from === 'admin' ? 'Admin' : 'Member'} → ${to === 'admin' ? 'Admin' : 'Member'}`);
  }
  if (entry.action === 'user.invited')
    parts.push(text(entry, 'role') === 'admin' ? 'As Admin' : 'As Member');
  if (entry.action === 'user.joined') {
    const via = text(entry, 'via');
    if (via === 'invite') parts.push('By invite');
    if (via === 'setup') parts.push('First-run setup');
    if (via === 'signup') parts.push('Signed up');
  }
  const count = entry.data['count'];
  if (typeof count === 'number' && count > 1) parts.push(`${count} records`);
  return parts.join(' · ');
}

/** Where the target can be opened, if anywhere (AC-9). */
export function targetHref(entry: AuditEntryOutput): string | undefined {
  const target = entry.target;
  if (target === null) return undefined;
  if (target.type === 'workspace') return '/settings/workspace';
  if (target.label === null) return undefined;
  switch (target.type) {
    case 'issue':
      return `/issue/${target.label}`;
    case 'team':
      return `/settings/teams/${encodeURIComponent(target.label)}/members`;
    case 'user':
    case 'invite':
      return '/settings/members';
    case 'api_key':
      return '/settings/workspace/api';
    case 'project':
    case 'document':
      return undefined;
  }
}

/** `2026-12-30 10:00:00 UTC`, for the tooltip and the details (§7). */
export const utcTime = (iso: string): string => `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;

export function localTime(iso: string, now: Date, locale?: string): string {
  const at = new Date(iso);
  return at.toLocaleString(locale, {
    day: 'numeric',
    month: 'short',
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
    hour: '2-digit',
    minute: '2-digit',
  });
}
