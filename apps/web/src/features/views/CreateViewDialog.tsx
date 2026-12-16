// "Save view" on a team's Issues page (SPEC-021 §3.4; PLAN-021 S18): the bar's filters, the tab's
// built-in filter and the display on screen, saved as a view of that team.
import { filterForSave, uuidv7, type Filter, type ViewState } from '@surface/domain';
import { viewCreate } from '@surface/operations';
import { useSyncStore } from '@surface/sync-react';
import { Button, Dialog, Input, toast } from '@surface/ui';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { viewPath } from './team-tab-paths.js';

export interface CreateViewDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly teamId: string;
  readonly teamKey: string;
  readonly builtIn: Filter | undefined;
  readonly filter: Filter | undefined;
  readonly display: ViewState;
  /** What the name field starts with: "Open bugs copy" when duplicating a view. */
  readonly initialName?: string;
}

const NAME_MAX = 80;

export function CreateViewDialog(props: CreateViewDialogProps) {
  const { open, onOpenChange } = props;
  const store = useSyncStore();
  const navigate = useNavigate();
  const [name, setName] = useState((props.initialName ?? '').slice(0, NAME_MAX));
  const saved = filterForSave(props.builtIn, props.filter);
  const trimmed = name.trim();
  const problem =
    'tooLarge' in saved
      ? 'These filters are too large to save. Remove some and try again.'
      : undefined;
  const ready = trimmed !== '' && problem === undefined;

  const create = () => {
    if (!ready || !('filter' in saved)) return;
    const id = uuidv7();
    const failed = () => {
      toast({ tone: 'danger', message: 'The view could not be saved. Try again.' });
    };
    try {
      store
        .dispatch(viewCreate, {
          id,
          name: trimmed,
          scope: { team: props.teamId },
          filters: saved.filter,
          display: props.display,
        })
        .then(undefined, failed);
    } catch {
      failed();
      return;
    }
    setName('');
    onOpenChange(false);
    void navigate({ href: viewPath(id) });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Create view"
      description={`Everyone who can see ${props.teamKey} will see this view.`}
      size="sm"
      footer={
        <Button variant="primary" disabled={!ready} onClick={create}>
          Create view
        </Button>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          create();
        }}
      >
        <Input
          label="Name"
          value={name}
          maxLength={NAME_MAX}
          autoFocus
          onChange={(event) => {
            setName(event.target.value);
          }}
          {...(problem === undefined ? {} : { error: problem })}
        />
      </form>
    </Dialog>
  );
}
