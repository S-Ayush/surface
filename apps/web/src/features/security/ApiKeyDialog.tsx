// Settings → Security → New API key (SPEC-060 §3.1, §7; PLAN-060 S5): a name, the permissions,
// the destructive switch, the teams and the current password; then the whole key, once, with
// Copy. The secret lives only in this dialog's flow: closing discards it, and an uncopied key
// asks "Close without copying the key?" first. While the key is being made the dialog stays open.
import { Team } from '@surface/domain/model';
import type { KeyPermission } from '@surface/domain';
import {
  Button,
  Checkbox,
  Dialog,
  Input,
  SegmentedControl,
  Switch,
  VisuallyHidden,
} from '@surface/ui';
import { useCallback, useId, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { copyText } from '../members/reset-link.js';
import { inviteTeamChoices } from '../invites/invite-form.js';
import {
  CLOSE_WITHOUT_COPY_QUESTION,
  closeNeedsConfirm,
  COPY_KEY_NOTE,
  destructiveAvailable,
  EMPTY_KEY_FORM,
  KEY_COPIED,
  KEY_COPY_FAILED,
  KEY_CREATED_ANNOUNCEMENT,
  KEY_FORM,
  KeyFlow,
  mayCloseKeyDialog,
  permissionChoices,
  withAccess,
  withPermission,
  withTeam,
  type KeyForm,
  type KeyView,
} from './api-key-form.js';
import { useApiKeysApi } from './api-keys-api.js';
import { permissionLabel } from './api-keys.js';
import styles from './security.module.css';

const ACCESS = [
  { value: 'full', label: 'Full access' },
  { value: 'selected', label: 'Only selected permissions' },
] as const;

const TEAM_ACCESS = [
  { value: 'all', label: 'All teams you can access' },
  { value: 'selected', label: 'Only selected teams' },
] as const;

export function ApiKeyDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated: () => void;
}) {
  // What the body shows, for the close guard (the body owns the flow).
  const [view, setView] = useState<KeyView>(KEY_FORM);
  const [asking, setAsking] = useState(false);
  // Nothing of one opening carries into the next: the close guard starts from the empty form, and
  // the question is gone. (The flow, and with it the key, goes with `KeyBody`.)
  if (!open && (view !== KEY_FORM || asking)) {
    setView(KEY_FORM);
    setAsking(false);
  }
  // Every way of closing (Esc, the X, Cancel, Done) comes here: not while the key is being made,
  // and a key that wasn't copied asks first.
  const requestClose = () => {
    if (!mayCloseKeyDialog(view)) return;
    if (closeNeedsConfirm(view)) setAsking(true);
    else onOpenChange(false);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else requestClose();
      }}
      title="New API key"
      size="md"
    >
      {/* A new form per opening: a key is never shown twice. */}
      {open && (
        <KeyBody
          asking={asking}
          onRequestClose={requestClose}
          onKeep={() => setAsking(false)}
          onClose={() => {
            setAsking(false);
            onOpenChange(false);
          }}
          onView={setView}
          onCreated={onCreated}
        />
      )}
    </Dialog>
  );
}

function KeyBody({
  asking,
  onRequestClose,
  onKeep,
  onClose,
  onView,
  onCreated,
}: {
  readonly asking: boolean;
  readonly onRequestClose: () => void;
  readonly onKeep: () => void;
  readonly onClose: () => void;
  readonly onView: (view: KeyView) => void;
  readonly onCreated: () => void;
}) {
  const app = useApp();
  const api = useApiKeysApi();
  const isAdmin = useObserved(useCallback(() => app.isAdmin() === true, [app]));
  const [view, setView] = useState<KeyView>(KEY_FORM);
  const [form, setForm] = useState<KeyForm>(EMPTY_KEY_FORM);
  const [flow] = useState(
    () =>
      new KeyFlow(
        api,
        (next) => {
          setView(next);
          onView(next);
          // The password isn't needed once the key exists.
          if (next.phase === 'shown') setForm(EMPTY_KEY_FORM);
        },
        onCreated,
      ),
  );
  const teams = useObserved(
    useCallback(() => {
      const store = app.store;
      return store === null || store.status !== 'ready'
        ? []
        : inviteTeamChoices(store.pool.all(Team));
    }, [app]),
  );

  if (view.phase === 'shown') {
    return (
      <ShownKey
        view={view}
        flow={flow}
        asking={asking}
        onRequestClose={onRequestClose}
        onKeep={onKeep}
        onClose={onClose}
      />
    );
  }
  return (
    <KeyFormFields
      view={view}
      form={form}
      setForm={setForm}
      isAdmin={isAdmin}
      teams={teams}
      onSubmit={() => void flow.create(form, isAdmin)}
      onCancel={onRequestClose}
    />
  );
}

export function KeyFormFields({
  view,
  form,
  setForm,
  isAdmin,
  teams,
  onSubmit,
  onCancel,
}: {
  readonly view: Extract<KeyView, { phase: 'form' }>;
  readonly form: KeyForm;
  readonly setForm: (form: KeyForm) => void;
  readonly isAdmin: boolean;
  readonly teams: readonly { readonly id: string; readonly key: string; readonly name: string }[];
  readonly onSubmit: () => void;
  readonly onCancel: () => void;
}) {
  const ids = useId();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSubmit();
  };
  // Mod+Enter creates, from any field (SPEC-060 §3.1).
  const onKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      onSubmit();
    }
  };
  const destructive = destructiveAvailable(form);
  return (
    <form className={styles.dialogBody} onSubmit={submit} onKeyDown={onKeyDown} noValidate>
      <Input
        label="Name"
        autoComplete="off"
        autoFocus
        value={form.name}
        error={view.errors.name}
        hint="Anything that tells you what uses the key, like Deploy script."
        onChange={(event) => setForm({ ...form, name: event.target.value })}
      />
      <div className={styles.field}>
        <span className={styles.label}>Permissions</span>
        <SegmentedControl
          aria-label="Permissions"
          size="sm"
          options={ACCESS}
          value={form.access}
          onValueChange={(access) => setForm(withAccess(form, access))}
        />
        {form.access === 'selected' && (
          <fieldset className={styles.choices} aria-label="Selected permissions">
            {permissionChoices(isAdmin).map((permission: KeyPermission) => (
              <Checkbox
                key={permission}
                label={permissionLabel(permission)}
                checked={form.permissions.includes(permission)}
                onCheckedChange={(checked) =>
                  setForm(withPermission(form, permission, checked === true))
                }
              />
            ))}
          </fieldset>
        )}
        {view.errors.permissions !== undefined && (
          <p role="alert" className={styles.fieldError}>
            {view.errors.permissions}
          </p>
        )}
      </div>
      <div className={styles.field}>
        <Switch
          label="Allow destructive actions"
          checked={destructive && form.allowDestructive}
          disabled={!destructive}
          aria-describedby={`${ids}-destructive`}
          onCheckedChange={(checked) => setForm({ ...form, allowDestructive: checked })}
        />
        <span id={`${ids}-destructive`} className={styles.note}>
          Delete issues, comments, labels and more.
        </span>
      </div>
      <div className={styles.field}>
        <span className={styles.label}>Team access</span>
        <SegmentedControl
          aria-label="Team access"
          size="sm"
          options={TEAM_ACCESS}
          value={form.teamAccess}
          onValueChange={(teamAccess) => setForm({ ...form, teamAccess })}
        />
        {form.teamAccess === 'selected' && (
          <fieldset className={styles.choices} aria-label="Selected teams">
            {teams.map((team) => (
              <Checkbox
                key={team.id}
                label={`${team.key} · ${team.name}`}
                checked={form.teams.includes(team.id)}
                onCheckedChange={(checked) => setForm(withTeam(form, team.id, checked === true))}
              />
            ))}
          </fieldset>
        )}
        {view.errors.teams !== undefined && (
          <p role="alert" className={styles.fieldError}>
            {view.errors.teams}
          </p>
        )}
      </div>
      <Input
        label="Current password"
        type="password"
        autoComplete="current-password"
        value={form.currentPassword}
        error={view.errors.currentPassword}
        hint="We ask so that a stolen browser session can't make a key."
        onChange={(event) => setForm({ ...form, currentPassword: event.target.value })}
      />
      {(view.error !== null || view.errors.allowDestructive !== undefined) && (
        <p role="alert" className={styles.formError}>
          {view.error ?? view.errors.allowDestructive}
        </p>
      )}
      <div className={styles.dialogActions}>
        <Button type="button" variant="ghost" disabled={view.busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={view.busy}>
          Create
        </Button>
      </div>
    </form>
  );
}

export function ShownKey({
  view,
  flow,
  asking,
  onRequestClose,
  onKeep,
  onClose,
}: {
  readonly view: Extract<KeyView, { phase: 'shown' }>;
  readonly flow: Pick<KeyFlow, 'markCopied'>;
  readonly asking: boolean;
  readonly onRequestClose: () => void;
  readonly onKeep: () => void;
  readonly onClose: () => void;
}) {
  const [copy, setCopy] = useState<'no' | 'yes' | 'failed'>('no');
  const doCopy = () => {
    void copyText(view.secret, navigator.clipboard).then((ok) => {
      setCopy(ok ? 'yes' : 'failed');
      if (ok) flow.markCopied();
    });
  };
  if (asking) {
    return (
      <div className={styles.dialogBody}>
        <p role="alert">
          {CLOSE_WITHOUT_COPY_QUESTION} {COPY_KEY_NOTE}
        </p>
        <div className={styles.dialogActions}>
          <Button variant="ghost" autoFocus onClick={onKeep}>
            Keep open
          </Button>
          <Button variant="danger" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className={styles.dialogBody}>
      {/* Announces that the key exists without reading it aloud. */}
      <VisuallyHidden>
        <p role="status">{KEY_CREATED_ANNOUNCEMENT}</p>
      </VisuallyHidden>
      <Input
        label="API key"
        value={view.secret}
        readOnly
        spellCheck={false}
        autoComplete="off"
        onFocus={(event) => event.target.select()}
        hint={COPY_KEY_NOTE}
      />
      <p role="status" className={copy === 'failed' ? styles.formError : styles.note}>
        {copy === 'yes' ? KEY_COPIED : copy === 'failed' ? KEY_COPY_FAILED : ''}
      </p>
      <div className={styles.dialogActions}>
        <Button variant="ghost" onClick={onRequestClose}>
          Done
        </Button>
        <Button variant="primary" autoFocus onClick={doCopy}>
          {copy === 'yes' ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </div>
  );
}
