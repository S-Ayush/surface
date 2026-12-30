// The template editor (SPEC-044 §3.1): name, note, the title and description new issues start with,
// and the composer's property pills. `Mod+Enter` saves; leaving with changes asks first. A reader
// sees the same page with every control off.
import {
  EMPTY_DOC,
  EMPTY_TEMPLATE_DATA,
  TEMPLATE_MESSAGES,
  TEMPLATE_NAME_MAX_LENGTH,
  TEMPLATE_NOTE_MAX_LENGTH,
  type DocNodeJSON,
  type TemplateData,
} from '@surface/domain';
import { templateCreate, templateUpdate, type InputOf } from '@surface/operations';
import { Button, Dialog, DialogClose, Input, toast } from '@surface/ui';
import { useBlocker, useNavigate } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import type { ScreenProps } from '../../../app/screens.js';
import { NotFoundPage } from '../../../pages/NotFoundPage.js';
import { useCommand, usePageScope } from '../../../shortcuts/ShortcutProvider.js';
import { CommentEditor as LazyEditor } from '../../comments/editor-host.js';
import { Pills } from '../../issues/Composer.js';
import {
  composerDescription,
  type ComposerState,
  type ComposerTeam,
  type ComposerWorld,
} from '../../issues/composer-model.js';
import { submitMutation, useShowsRejection, type MutationStore } from '../../teams/submit.js';
import { TeamSettingsLayout } from '../../teams/TeamSettingsLayout.js';
import type { TeamDetails } from '../../teams/useTeams.js';
import { templateProjectAllowed, usableData, type TemplateItem } from '../model.js';
import { createTemplateInput, docInput } from './create-input.js';
import styles from './templates.module.css';
import { useTeamTemplates } from './useTeamTemplates.js';
import type { ReadonlyPool } from '@surface/sync-client';

export function TeamTemplateScreen({ params }: ScreenProps) {
  return (
    <TeamSettingsLayout teamKey={params['key'] ?? ''}>
      {(details) => (
        <Loaded
          key={`${details.team.id}:${params['templateId'] ?? ''}`}
          details={details}
          templateId={params['templateId'] ?? 'new'}
        />
      )}
    </TeamSettingsLayout>
  );
}

function Loaded({
  details,
  templateId,
}: {
  readonly details: TeamDetails;
  readonly templateId: string;
}) {
  const data = useTeamTemplates(details.team.id, details.member);
  const [seen, setSeen] = useState<TemplateItem>();
  if (data === null) return null;
  const team = data.world.teams.find((t) => t.id === details.team.id);
  const live = data.templates.find((t) => t.id === templateId);
  // Deleted elsewhere while open: the editor stays, with what was typed.
  if (live !== undefined && seen?.id !== live.id) setSeen(live);
  const template = live ?? seen;
  // A new template's id is not in the replica until it is saved.
  if (team === undefined || (templateId !== 'new' && template === undefined)) {
    return <NotFoundPage />;
  }
  if (templateId === 'new' && !data.canEdit) return <NotFoundPage />;
  return (
    <Editor
      teamKey={team.key}
      team={team}
      world={data.world}
      store={data.store}
      pool={data.store.pool}
      canEdit={data.canEdit}
      {...(template === undefined ? {} : { template })}
      deleted={template !== undefined && live === undefined}
    />
  );
}

interface Form {
  readonly name: string;
  readonly note: string;
  readonly data: TemplateData;
}

/** A deleted label reads as SPEC-044 §4 names it. */
const staleName = (dropped: string) => (dropped === 'a deleted label' ? 'Unknown label' : dropped);

/** The `template.update` fields for what differs from `before`. */
function changes(before: Form, now: Form): Omit<InputOf<typeof templateUpdate>, 'template'> {
  const a = before.data;
  const b = now.data;
  const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
  return {
    ...(now.name.trim() === before.name ? {} : { name: now.name.trim() }),
    ...(now.note.trim() === before.note ? {} : { note: now.note.trim() }),
    ...(b.title.trim() === a.title.trim() ? {} : { title: b.title.trim() }),
    ...(same(a.description, b.description)
      ? {}
      : { description: b.description === null ? null : docInput(b.description) }),
    ...(a.statusId === b.statusId ? {} : { status: b.statusId }),
    ...(a.priority === b.priority ? {} : { priority: b.priority }),
    ...(a.assigneeId === b.assigneeId ? {} : { assignee: b.assigneeId }),
    ...(same(a.labelIds, b.labelIds) ? {} : { labels: [...b.labelIds] }),
    ...(a.estimate === b.estimate ? {} : { estimate: b.estimate }),
    ...(a.projectId === b.projectId ? {} : { project: b.projectId }),
  };
}

function Editor({
  teamKey,
  team,
  world,
  store,
  pool,
  canEdit,
  template,
  deleted,
}: {
  readonly teamKey: string;
  readonly team: ComposerTeam;
  readonly world: ComposerWorld;
  readonly store: MutationStore;
  readonly pool: ReadonlyPool;
  readonly canEdit: boolean;
  readonly template?: TemplateItem;
  readonly deleted: boolean;
}) {
  const navigate = useNavigate();
  const showsRejection = useShowsRejection();
  // What the form started from: values that can no longer be used are already left out of it.
  const [{ initial, dropped }] = useState(() => {
    const usable = usableData(world, team, template?.data ?? EMPTY_TEMPLATE_DATA);
    return {
      initial: { name: template?.name ?? '', note: template?.note ?? '', data: usable.data },
      dropped: usable.dropped,
    };
  });
  const [form, setForm] = useState<Form>(initial);
  const [stored] = useState<Form>(() => ({ ...initial, data: template?.data ?? initial.data }));
  const [nameError, setNameError] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const saved = useRef(false);
  const dirty = Object.keys(changes(initial, form)).length > 0;
  const set = (patch: Partial<TemplateData>) => {
    setForm((current) => ({ ...current, data: { ...current.data, ...patch } }));
  };

  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) =>
      canEdit && dirty && !saved.current && current.pathname !== next.pathname,
    enableBeforeUnload: () => canEdit && dirty && !saved.current,
    withResolver: true,
  });

  const back = () => {
    void navigate({ to: '/settings/teams/$key/templates', params: { key: teamKey } });
  };

  const save = async () => {
    if (!canEdit || busy) return;
    const name = form.name.trim();
    if (name === '') {
      setNameError(TEMPLATE_MESSAGES.nameRequired);
      return;
    }
    setError(undefined);
    setBusy(true);
    const data = { ...form.data, title: form.data.title.trim() };
    // Against the stored values, so what is no longer available is removed, as the note says.
    const patch = changes(stored, { ...form, data });
    const result =
      template === undefined || deleted
        ? await submitMutation(
            store,
            templateCreate,
            createTemplateInput(team.id, name, form.note.trim(), data),
            { showsRejection },
          )
        : Object.keys(patch).length > 0
          ? await submitMutation(
              store,
              templateUpdate,
              // `status` is a reference within a team, so the update names it.
              { template: template.id, team: team.id, ...patch },
              { showsRejection },
            )
          : ({ kind: 'confirmed' } as const);
    setBusy(false);
    if (result.kind === 'rejected' || result.kind === 'failed') {
      setError(result.message);
      return;
    }
    saved.current = true;
    toast({ message: 'Template saved.' });
    back();
  };

  usePageScope('template-editor');
  useCommand('template-editor:save', () => void save(), { when: () => canEdit });

  // The pills work on a composer state; a template is one without a due date or a milestone.
  const state: ComposerState = {
    teamId: team.id,
    title: form.data.title,
    description: null,
    statusId: form.data.statusId,
    priority: form.data.priority,
    assigneeId: form.data.assigneeId,
    labelIds: form.data.labelIds,
    estimate: form.data.estimate,
    projectId: form.data.projectId,
    dueDate: null,
  };
  const [typed, setTyped] = useState<DocNodeJSON>(initial.data.description ?? EMPTY_DOC);
  const description =
    form.data.description ?? (composerDescription(typed) === null ? typed : EMPTY_DOC);

  return (
    <form
      className={styles.form}
      noValidate
      aria-label={template === undefined ? 'New template' : `Template ${template.name}`}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {!canEdit && <p className={styles.note}>Join the team to edit its templates.</p>}
      {deleted && (
        <p className={styles.note} role="alert">
          This template was deleted. Saving creates it again.
        </p>
      )}
      {dropped.length > 0 && (
        <p className={styles.note} role="status">
          No longer available: {dropped.map(staleName).join(', ')}.
          {canEdit ? ' Saving removes them.' : ''}
        </p>
      )}
      <fieldset className={styles.fields} disabled={!canEdit}>
        <Input
          label="Name"
          autoFocus={template === undefined}
          maxLength={TEMPLATE_NAME_MAX_LENGTH}
          value={form.name}
          error={nameError}
          onChange={(event) => {
            setNameError(undefined);
            setForm({ ...form, name: event.target.value });
          }}
        />
        <Input
          label="Note"
          placeholder="Shown when picking the template"
          maxLength={TEMPLATE_NOTE_MAX_LENGTH}
          value={form.note}
          onChange={(event) => {
            setForm({ ...form, note: event.target.value });
          }}
        />
        <div className={styles.issue} role="group" aria-label="What new issues start with">
          <Input
            aria-label="Issue title"
            placeholder="Issue title"
            size="lg"
            value={form.data.title}
            onChange={(event) => {
              set({ title: event.target.value });
            }}
          />
          <div className={styles.description}>
            <LazyEditor
              mode="description"
              readOnly={!canEdit}
              value={description}
              onChange={(doc) => {
                setTyped(doc);
                set({ description: composerDescription(doc) });
              }}
              placeholder="Add description…"
              ariaLabel="Description"
              mentionScope={{ teamId: team.id }}
              onError={(message) => {
                toast({ tone: 'danger', message });
              }}
            />
          </div>
          <div className={styles.pills}>
            <Pills
              world={world}
              state={state}
              set={(patch) => {
                set({
                  ...(patch.statusId === undefined ? {} : { statusId: patch.statusId }),
                  ...(patch.priority === undefined ? {} : { priority: patch.priority }),
                  ...(patch.assigneeId === undefined ? {} : { assigneeId: patch.assigneeId }),
                  ...(patch.labelIds === undefined ? {} : { labelIds: [...patch.labelIds] }),
                  ...(patch.estimate === undefined ? {} : { estimate: patch.estimate }),
                  ...(patch.projectId === undefined ? {} : { projectId: patch.projectId }),
                });
              }}
              template={{
                projectAllowed: (id) => templateProjectAllowed(pool, world, team, id),
              }}
            />
          </div>
        </div>
      </fieldset>
      {error !== undefined && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      <div className={styles.footer}>
        <Button type="button" onClick={back}>
          {canEdit ? 'Cancel' : 'Back'}
        </Button>
        {canEdit && (
          <Button type="submit" variant="primary" shortcut="Mod+Enter" disabled={busy}>
            Save template
          </Button>
        )}
      </div>
      <Dialog
        open={blocker.status === 'blocked'}
        onOpenChange={(open) => {
          if (!open) blocker.reset?.();
        }}
        title="Discard changes to this template?"
        description="What you changed hasn’t been saved."
        size="sm"
        footer={
          <>
            <DialogClose>
              <Button>Keep editing</Button>
            </DialogClose>
            <Button variant="danger" onClick={() => blocker.proceed?.()}>
              Discard changes
            </Button>
          </>
        }
      />
    </form>
  );
}
