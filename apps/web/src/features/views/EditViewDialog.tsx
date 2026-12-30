// Edit view (SPEC-021 §3.4 items 4 to 6; PLAN-021 S18): only what changed is sent.
import { FilterSchema, readViewState } from '@surface/domain';
import { CustomView, Team, TeamMembership } from '@surface/domain/model';
import { viewUpdate } from '@surface/operations';
import { useSyncStore } from '@surface/sync-react';
import { Button, Dialog } from '@surface/ui';
import { useState } from 'react';
import { useApp } from '../../app/context.js';
import { submitMutation, useShowsRejection } from '../teams/submit.js';
import { scopeProblem } from './view-cleanup.js';
import { scopeInput, ViewFields, type ViewFormValue } from './ViewFields.js';

export function EditViewDialog({ viewId, onClose }: { viewId: string; onClose: () => void }) {
  const app = useApp();
  const store = useSyncStore();
  const [initial] = useState<ViewFormValue>(() => {
    const view = app.readyStore?.pool.get(CustomView, viewId);
    return {
      name: view?.name ?? '',
      description: view?.description ?? '',
      icon: view?.icon ?? null,
      color: view?.color ?? null,
      scope: view?.scope === 'team' ? (view.teamId ?? 'workspace') : (view?.scope ?? 'workspace'),
      ownerId: view?.ownerId ?? null,
    };
  });
  const [value, setValue] = useState(initial);
  const trimmed = value.name.trim();
  const mayMakePersonal =
    initial.scope === 'personal' ||
    initial.ownerId === app.session?.userId ||
    app.isAdmin() === true;

  const [error, setError] = useState<string | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const showsRejection = useShowsRejection();

  // §4.4 and §3.4 item 5, before sending: the whole scope sees what the view names, and its owner
  // sees its team. A rename, icon or description runs neither.
  const problem = (): string | undefined => {
    const pool = app.readyStore?.pool;
    const view = pool?.get(CustomView, viewId);
    if (pool === undefined || view === undefined || value.scope === 'personal') return undefined;
    if (value.scope === initial.scope && value.ownerId === initial.ownerId) return undefined;
    const team = value.scope === 'workspace' ? undefined : pool.get(Team, value.scope);
    if (
      team?.private === true &&
      !pool
        .all(TeamMembership)
        .some((m) => m.teamId === team.id && m.userId === (value.ownerId ?? initial.ownerId))
    ) {
      return `The owner must be able to see ${team.key}. Pick a member of ${team.key}.`;
    }
    const filters = FilterSchema.safeParse(view.filters);
    // A project view's filters name other things, and the server checks them.
    if (value.scope === initial.scope || view.model === 'project' || !filters.success) {
      return undefined;
    }
    return scopeProblem(pool, filters.data, readViewState(view.display), value.scope);
  };

  const save = async () => {
    if (trimmed === '' || pending) return;
    const changes = {
      ...(trimmed === initial.name ? {} : { name: trimmed }),
      ...(value.description.trim() === initial.description
        ? {}
        : { description: value.description.trim() }),
      ...(value.icon === initial.icon ? {} : { icon: value.icon }),
      ...(value.color === initial.color ? {} : { color: value.color }),
      ...(value.scope === initial.scope ? {} : { scope: scopeInput(value.scope) }),
      ...(value.scope === 'personal' || value.ownerId === null || value.ownerId === initial.ownerId
        ? {}
        : { owner: value.ownerId }),
    };
    if (Object.keys(changes).length > 0) {
      const refused = problem();
      if (refused !== undefined) {
        setError(refused);
        return;
      }
      setPending(true);
      const result = await submitMutation(
        store,
        viewUpdate,
        { view: viewId, ...changes },
        { showsRejection },
      );
      setPending(false);
      if (result.kind === 'rejected' || result.kind === 'failed') {
        setError(result.message);
        return;
      }
    }
    onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Edit view"
      size="md"
      footer={
        <Button variant="primary" disabled={trimmed === '' || pending} onClick={() => void save()}>
          Save view
        </Button>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void save();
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
          // A personal view's owner is always its creator, so it has no owner to pick.
          showOwner={initial.scope !== 'personal'}
          allowPersonal={mayMakePersonal}
        />
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
