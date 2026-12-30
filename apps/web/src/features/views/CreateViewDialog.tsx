// "Save view" (SPEC-021 §3.4 item 2; PLAN-021 S18): the bar's filters, the page's built-in filter
// and the display on screen, saved as a view. Duplicate and New view open it too.
import { filterForSave, uuidv7, type Filter, type ViewState } from '@surface/domain';
import { CustomView } from '@surface/domain/model';
import { viewCreate } from '@surface/operations';
import { useSyncStore } from '@surface/sync-react';
import { Button, Dialog, toast } from '@surface/ui';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useApp } from '../../app/context.js';
import { submitMutation, useShowsRejection } from '../teams/submit.js';
import { viewPath } from './team-tab-paths.js';
import { cleanForSave, EMPTY_CONDITION_MESSAGE, scopeProblem } from './view-cleanup.js';
import { scopeInput, ViewFields, type ScopeChoice, type ViewFormValue } from './ViewFields.js';

export interface CreateViewDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Where the page is: the scope the dialog starts with. */
  readonly teamId?: string | undefined;
  readonly teamKey?: string | undefined;
  readonly scope?: ScopeChoice | undefined;
  readonly builtIn: Filter | undefined;
  readonly filter: Filter | undefined;
  readonly display: ViewState;
  /** What the name field starts with: "Open bugs copy" when duplicating a view. */
  readonly initialName?: string;
  /** The view being duplicated: its description, icon and colour are copied. */
  readonly sourceViewId?: string | undefined;
  /** Runs before the new view opens, so a page with unsaved filters lets the user leave. */
  readonly onCreated?: () => void;
}

const TOO_LARGE = 'These filters are too large to save. Remove some and try again.';

export function CreateViewDialog(props: CreateViewDialogProps) {
  const { open, onOpenChange } = props;
  const app = useApp();
  const store = useSyncStore();
  const navigate = useNavigate();
  const [value, setValue] = useState<ViewFormValue>(() => {
    const source =
      props.sourceViewId === undefined
        ? undefined
        : app.readyStore?.pool.get(CustomView, props.sourceViewId);
    return {
      name: (props.initialName ?? '').slice(0, 80),
      description: source?.description ?? '',
      icon: source?.icon ?? null,
      color: source?.color ?? null,
      scope: props.scope ?? props.teamId ?? 'workspace',
      ownerId: null,
    };
  });
  const [error, setError] = useState<string | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const showsRejection = useShowsRejection();
  const saved = filterForSave(props.builtIn, props.filter);
  const trimmed = value.name.trim();
  const tooLarge = 'tooLarge' in saved;
  const ready = trimmed !== '' && !tooLarge && !pending;

  const create = async () => {
    const replica = app.readyStore;
    if (!ready || !('filter' in saved) || replica === null) return;
    const cleaned = cleanForSave(replica.pool, saved.filter);
    if (cleaned.blocked) {
      toast({ tone: 'danger', message: EMPTY_CONDITION_MESSAGE });
      return;
    }
    const problem = scopeProblem(replica.pool, cleaned.filter, props.display, value.scope);
    if (problem !== undefined) {
      setError(problem);
      return;
    }
    const id = uuidv7();
    // The dialog waits for the server's answer, so a refusal keeps the name and filters here.
    setPending(true);
    const result = await submitMutation(
      store,
      viewCreate,
      {
        id,
        name: trimmed,
        description: value.description.trim(),
        icon: value.icon,
        color: value.color,
        scope: scopeInput(value.scope),
        filters: cleaned.filter,
        display: props.display,
      },
      { showsRejection },
    );
    setPending(false);
    if (result.kind === 'rejected' || result.kind === 'failed') {
      setError(result.message);
      return;
    }
    if (cleaned.note !== undefined) toast({ message: cleaned.note });
    props.onCreated?.();
    onOpenChange(false);
    void navigate({ href: viewPath(id) });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Create view"
      size="md"
      footer={
        <Button variant="primary" disabled={!ready} onClick={() => void create()}>
          Create view
        </Button>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void create();
          }
        }}
      >
        <ViewFields
          value={value}
          onChange={(patch) => {
            setError(undefined);
            setValue((held) => ({ ...held, ...patch }));
          }}
          error={error}
          nameError={tooLarge ? TOO_LARGE : undefined}
        />
        {/* Enter in the name field submits; the button itself sits in the dialog's footer. */}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
