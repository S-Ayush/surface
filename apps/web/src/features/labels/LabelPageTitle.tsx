// The label page's title and its right-click menu (SPEC-022 §3.11, "Label page header"): the label
// row's commands without "View labeled issues" (it is this page), plus Reset display to default.
import { Label, Team } from '@surface/domain/model';
import {
  labelArchive,
  labelDelete,
  labelMoveToWorkspace,
  labelUnarchive,
  labelUpdate,
  type InputOf,
} from '@surface/operations';
import { Button, Dialog, DialogClose, Input } from '@surface/ui';
import { useCallback, useState } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { useRowTarget, type RowAction } from '../context-menu/row-commands.js';
import { useFavorite } from '../favorites/FavoriteButton.js';
import { submitMutation, toastIfFailed, useShowsRejection } from '../teams/submit.js';
import { deleteLabelText } from './model.js';
import { useLabels } from './useLabels.js';
import styles from './labels.module.css';

type Step = 'rename' | 'move' | 'archive' | 'delete';

export function LabelPageTitle({
  id,
  name,
  onReset,
}: {
  id: string;
  name: string;
  /** Set when the user has a display of their own for this page. */
  onReset?: (() => void) | undefined;
}) {
  const app = useApp();
  const favorite = useFavorite({ label: id });
  const showsRejection = useShowsRejection();
  const facts = useObserved(
    useCallback(() => {
      const pool = app.readyStore?.pool;
      const label = pool?.get(Label, id);
      if (pool === undefined || label === undefined) return '';
      const key = label.teamId === null ? '' : (pool.get(Team, label.teamId)?.key ?? '');
      const groupArchived =
        label.parentId !== null && pool.get(Label, label.parentId)?.archivedAt != null;
      return JSON.stringify({
        teamId: label.teamId,
        key,
        isGroup: label.isGroup,
        grouped: label.parentId !== null,
        archived: label.archivedAt !== null,
        groupArchived,
      });
    }, [app, id]),
  );
  const label =
    facts === ''
      ? undefined
      : (JSON.parse(facts) as {
          teamId: string | null;
          key: string;
          isGroup: boolean;
          grouped: boolean;
          archived: boolean;
          groupArchived: boolean;
        });
  const data = useLabels(
    label?.teamId == null
      ? { kind: 'workspace' }
      : { kind: 'team', teamId: label.teamId, teamKey: label.key },
  );
  const [step, setStep] = useState<Step>();
  const [draft, setDraft] = useState(name);
  const [error, setError] = useState<string>();
  const teamArg = label === undefined || label.teamId === null ? {} : { team: label.key };

  const run = async <
    Op extends
      | typeof labelUpdate
      | typeof labelDelete
      | typeof labelMoveToWorkspace
      | typeof labelArchive
      | typeof labelUnarchive,
  >(
    op: Op,
    input: InputOf<Op>,
  ): Promise<void> => {
    const store = app.readyStore;
    if (store === null) return;
    const result = await submitMutation(store, op, input, { showsRejection });
    if (result.kind === 'rejected' || result.kind === 'failed') setError(result.message);
    else setStep(undefined);
  };
  const ask = (next: Step) => () => {
    setError(undefined);
    setDraft(name);
    setStep(next);
  };

  const actions: RowAction[] = [];
  const edit = label !== undefined && data?.access.edit === true;
  if (edit) actions.push({ id: 'label:rename', title: 'Edit label name…', run: ask('rename') });
  if (edit && data.access.move && label.teamId !== null && !label.grouped) {
    actions.push({
      id: 'label:move-to-workspace',
      title: 'Move to workspace…',
      run: ask('move'),
    });
  }
  actions.push({
    id: 'label:favorite',
    title: favorite.id === null ? 'Add to favorites' : 'Remove favorite',
    run: favorite.toggle,
  });
  if (onReset !== undefined) {
    actions.push({ id: 'label:reset-display', title: 'Reset display to default', run: onReset });
  }
  if (edit && !label.archived) {
    actions.push({ id: 'label:archive', title: 'Archive…', run: ask('archive') });
  } else if (edit && !label.groupArchived) {
    actions.push({
      id: 'label:archive',
      title: 'Unarchive',
      run: () => {
        const store = app.readyStore;
        if (store === null) return;
        void submitMutation(store, labelUnarchive, { label: id, ...teamArg }).then(toastIfFailed);
      },
    });
  }
  if (edit) {
    actions.push({
      id: 'label:delete',
      title: 'Delete label…',
      destructive: true,
      run: ask('delete'),
    });
  }
  const target = useRowTarget('label', name, actions, id);

  const text = {
    rename: { title: 'Edit label name', description: undefined, confirm: 'Save' },
    move: {
      title: `Move "${name}" to the workspace?`,
      description: "This label will be available to every team. This can't be undone.",
      confirm: 'Move to workspace',
    },
    archive: {
      title: `Archive label "${name}"?`,
      description: `This label will no longer be available to apply to issues. Issues with the label already applied will remain unchanged.${label?.isGroup === true ? ' Its labels are archived too.' : ''}`,
      confirm: 'Archive',
    },
    delete: {
      title: `Delete label "${name}"?`,
      description: deleteLabelText(undefined),
      confirm: 'Delete',
    },
  };
  const confirm = () => {
    if (step === 'rename') void run(labelUpdate, { label: id, ...teamArg, name: draft });
    else if (step === 'move') {
      void run(labelMoveToWorkspace, { label: id, team: label?.key ?? '' });
    } else if (step === 'archive') void run(labelArchive, { label: id, ...teamArg });
    else if (step === 'delete') void run(labelDelete, { label: id, ...teamArg });
  };
  const open = step === undefined ? undefined : text[step];

  return (
    <>
      <span tabIndex={0} {...target}>
        {name}
      </span>
      {open === undefined ? null : (
        <Dialog
          open
          onOpenChange={(next) => {
            if (!next) setStep(undefined);
          }}
          title={open.title}
          {...(open.description === undefined ? {} : { description: open.description })}
          size="sm"
          footer={
            <>
              <DialogClose>
                <Button variant="ghost">Cancel</Button>
              </DialogClose>
              <Button variant={step === 'delete' ? 'danger' : 'primary'} onClick={confirm}>
                {open.confirm}
              </Button>
            </>
          }
        >
          {step === 'rename' ? (
            <Input
              aria-label="Label name"
              autoFocus
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') confirm();
              }}
            />
          ) : null}
          {error === undefined ? null : (
            <p role="alert" className={styles.formError}>
              {error}
            </p>
          )}
        </Dialog>
      )}
    </>
  );
}
