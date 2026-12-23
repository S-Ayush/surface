// Settings → Security → New API key (SPEC-060 §3.1, §7; PLAN-060 S5), apart from React so it
// tests without a browser. The person names the key, picks its permissions and teams and confirms
// with their password; the secret comes back once and is shown until the dialog closes. It is
// held only by the flow's view: never in the replica, storage, the URL or a log.
import { KEY_PERMISSIONS, type KeyPermission } from '@surface/domain';
import { API_KEY_NAME_MAX, API_KEY_TEAMS_MAX } from '@surface/operations';
import type { ApiKey, ApiKeysApi, CreateKeyField } from './api-keys-api.js';

export type KeyForm = {
  readonly name: string;
  readonly access: 'full' | 'selected';
  /** Used when `access` is `'selected'`. Starts with Read only (SPEC-060 §3.1). */
  readonly permissions: readonly KeyPermission[];
  readonly allowDestructive: boolean;
  readonly teamAccess: 'all' | 'selected';
  /** Team ids, used when `teamAccess` is `'selected'`. */
  readonly teams: readonly string[];
  readonly currentPassword: string;
};

export const EMPTY_KEY_FORM: KeyForm = {
  name: '',
  access: 'selected',
  permissions: ['read'],
  allowDestructive: false,
  teamAccess: 'all',
  teams: [],
  currentPassword: '',
};

/** The permissions the dialog offers: Admin only to Admins (SPEC-060 §3.1). */
export function permissionChoices(isAdmin: boolean): readonly KeyPermission[] {
  return KEY_PERMISSIONS.filter((permission) => permission !== 'admin' || isAdmin);
}

/** Whether "Allow destructive actions" can apply: full access, Write or Admin (§3.1). */
export function destructiveAvailable(form: Pick<KeyForm, 'access' | 'permissions'>): boolean {
  return (
    form.access === 'full' ||
    form.permissions.includes('write') ||
    form.permissions.includes('admin')
  );
}

/** The form without a destructive switch that no longer applies. */
function settled(form: KeyForm): KeyForm {
  return destructiveAvailable(form) || !form.allowDestructive
    ? form
    : { ...form, allowDestructive: false };
}

export function withAccess(form: KeyForm, access: KeyForm['access']): KeyForm {
  return settled({ ...form, access });
}

export function withPermission(form: KeyForm, permission: KeyPermission, on: boolean): KeyForm {
  const rest = form.permissions.filter((item) => item !== permission);
  const permissions = (on ? [...rest, permission] : rest).sort(
    (a, b) => KEY_PERMISSIONS.indexOf(a) - KEY_PERMISSIONS.indexOf(b),
  );
  return settled({ ...form, permissions });
}

export function withTeam(form: KeyForm, teamId: string, on: boolean): KeyForm {
  const rest = form.teams.filter((id) => id !== teamId);
  return { ...form, teams: on ? [...rest, teamId] : rest };
}

export type KeyFormErrors = Partial<Record<CreateKeyField, string>>;

/** What is wrong before anything is sent, in the order the fields appear. */
export function keyFormProblems(form: KeyForm, isAdmin: boolean): KeyFormErrors {
  const problems: Record<string, string> = {};
  const name = form.name.trim();
  if (name === '') problems['name'] = 'API key name is required, like Deploy script.';
  else if (name.length > API_KEY_NAME_MAX) {
    problems['name'] = `API key name must be ${API_KEY_NAME_MAX} characters or fewer.`;
  }
  const chosen = form.permissions.filter((permission) => permission !== 'admin' || isAdmin);
  if (form.access === 'selected' && chosen.length === 0) {
    problems['permissions'] = 'Choose at least one permission, or full access.';
  }
  if (form.teamAccess === 'selected') {
    if (form.teams.length === 0) problems['teams'] = 'Choose at least one team, or all teams.';
    else if (form.teams.length > API_KEY_TEAMS_MAX) {
      problems['teams'] = `Choose ${API_KEY_TEAMS_MAX} teams or fewer.`;
    }
  }
  if (form.currentPassword === '') problems['currentPassword'] = 'Enter your current password.';
  return problems;
}

export type KeyView =
  | {
      readonly phase: 'form';
      readonly busy: boolean;
      /** Under each field. */
      readonly errors: KeyFormErrors;
      /** Above the buttons: what isn't about one field. */
      readonly error: string | null;
    }
  | {
      readonly phase: 'shown';
      readonly key: ApiKey;
      /** The whole key. Held here and nowhere else. */
      readonly secret: string;
      /** Whether Copy worked: until then, closing asks first. */
      readonly copied: boolean;
    };

export const KEY_FORM: Extract<KeyView, { phase: 'form' }> = {
  phase: 'form',
  busy: false,
  errors: {},
  error: null,
};

export class KeyFlow {
  #view: KeyView = KEY_FORM;

  constructor(
    private readonly api: Pick<ApiKeysApi, 'create'>,
    private readonly onView: (view: KeyView) => void,
    /** After a create, or one that may have worked: the list reloads. */
    private readonly onCreated: () => void = () => undefined,
  ) {}

  get view(): KeyView {
    return this.#view;
  }

  /** Sends the form (`isAdmin` as of now: the role can settle while the dialog is open). One request at a time: a second click while it runs does nothing. */
  async create(form: KeyForm, isAdmin: boolean): Promise<void> {
    if (this.#view.phase !== 'form' || this.#view.busy) return;
    const errors = keyFormProblems(form, isAdmin);
    if (Object.keys(errors).length > 0) {
      this.#show({ ...KEY_FORM, errors });
      return;
    }
    this.#show({ ...KEY_FORM, busy: true });
    const answer = await this.api.create({
      name: form.name.trim(),
      permissions: form.access === 'full' ? 'full' : form.permissions,
      allowDestructive: destructiveAvailable(form) && form.allowDestructive,
      ...(form.teamAccess === 'selected' ? { teams: form.teams } : {}),
      currentPassword: form.currentPassword,
    });
    if (answer.ok) {
      this.#show({ phase: 'shown', key: answer.key, secret: answer.secret, copied: false });
      this.onCreated();
      return;
    }
    if (answer.unconfirmed === true) this.onCreated();
    this.#show(
      answer.field === undefined
        ? { ...KEY_FORM, error: answer.message }
        : { ...KEY_FORM, errors: { [answer.field]: answer.message } },
    );
  }

  /** Copy worked: closing no longer asks. */
  markCopied(): void {
    if (this.#view.phase === 'shown') this.#show({ ...this.#view, copied: true });
  }

  #show(view: KeyView): void {
    this.#view = view;
    this.onView(view);
  }
}

/** Whether the dialog may close at all: not while the key is being made, or its secret is lost. */
export function mayCloseKeyDialog(view: KeyView): boolean {
  return !(view.phase === 'form' && view.busy);
}

/** Whether closing must ask first: the key is shown and wasn't copied (SPEC-060 §3.1). */
export function closeNeedsConfirm(view: KeyView): boolean {
  return view.phase === 'shown' && !view.copied;
}

export const CLOSE_WITHOUT_COPY_QUESTION = 'Close without copying the key?';
export const COPY_KEY_NOTE = "Copy this key now. You won't be able to see it again.";
export const KEY_COPIED = 'Copied';
export const KEY_COPY_FAILED = 'Couldn’t copy. Select the key and copy it.';
export const KEY_CREATED_ANNOUNCEMENT = 'Key created';
