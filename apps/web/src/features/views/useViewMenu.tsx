// A saved view's menu (SPEC-022 §3.11), for its tab and for its row on the Views pages: the row
// commands registered here, beside "Copy view URL" (the replica's) and the favorite operations.
import { FilterSchema, readViewState } from '@surface/domain';
import { CustomView } from '@surface/domain/model';
import { useSyncStore } from '@surface/sync-react';
import { useState, type ReactNode } from 'react';
import { useApp } from '../../app/context.js';
import { useRowTarget, type RowAction } from '../context-menu/row-commands.js';
import { CreateViewDialog } from './CreateViewDialog.js';
import { DeleteViewDialog } from './DeleteViewDialog.js';
import { EditViewDialog } from './EditViewDialog.js';
import { useStoredViewState } from './use-tab-view-state.js';
import { viewStateSenderFor } from './view-state-sender.js';

export interface MenuView {
  readonly id: string;
  readonly name: string;
  readonly ownerId: string;
  readonly scope: string;
  readonly teamId: string | null;
  readonly teamKey: string | null;
  /** A view of projects has no issue display to save, and is not duplicated. */
  readonly project: boolean;
}

export function useViewMenu(view: MenuView, onDeleted?: () => void) {
  const app = useApp();
  const store = useSyncStore();
  const [dialog, setDialog] = useState<'edit' | 'duplicate' | 'delete' | null>(null);
  const close = () => {
    setDialog(null);
  };
  const target = { view: view.id };
  const { state, personal } = useStoredViewState(target);
  // The server decides; this only keeps the item out of the menu of someone it would refuse.
  const mayDelete = view.ownerId === app.session?.userId || app.isAdmin() === true;

  const actions: RowAction[] = [
    { id: 'view:edit', title: 'Edit view…', run: () => setDialog('edit') },
  ];
  if (!view.project) {
    actions.push(
      { id: 'view:duplicate', title: 'Duplicate view…', run: () => setDialog('duplicate') },
      {
        id: 'view:set-default',
        title: 'Set display as default for everyone',
        run: () => {
          void viewStateSenderFor(store).setViewStateDefault(target, state);
        },
      },
    );
    if (personal) {
      actions.push({
        id: 'view:reset-display',
        title: 'Reset display to default',
        run: () => {
          void viewStateSenderFor(store).resetViewState(target);
        },
      });
    }
  }
  if (mayDelete) {
    actions.push({
      id: 'view:delete',
      title: 'Delete view…',
      destructive: true,
      run: () => setDialog('delete'),
    });
  }
  const menu = useRowTarget('view', view.name, actions, view.id);

  const dialogs: ReactNode = (
    <>
      {dialog === 'edit' && <EditViewDialog viewId={view.id} onClose={close} />}
      {dialog === 'duplicate' && <DuplicateView view={view} onClose={close} />}
      {dialog === 'delete' && (
        <DeleteViewDialog
          viewId={view.id}
          name={view.name}
          lists={view.project ? 'projects' : 'issues'}
          open
          onClose={close}
          {...(onDeleted === undefined ? {} : { onDeleted })}
        />
      )}
    </>
  );
  return { menu, dialogs };
}

function DuplicateView({ view, onClose }: { view: MenuView; onClose: () => void }) {
  const app = useApp();
  const source = app.readyStore?.pool.get(CustomView, view.id);
  const parsed = FilterSchema.safeParse(source?.filters);
  if (source === undefined || !parsed.success) return null;
  return (
    <CreateViewDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      teamId={view.teamId ?? undefined}
      teamKey={view.teamKey ?? undefined}
      scope={view.scope === 'team' ? (view.teamId ?? 'workspace') : view.scope}
      builtIn={undefined}
      filter={parsed.data}
      display={readViewState(source.display)}
      initialName={`${view.name} copy`}
      sourceViewId={view.id}
    />
  );
}
