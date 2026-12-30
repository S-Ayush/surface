// Edit view (SPEC-021 §3.4 items 4 to 6; PLAN-021 S18): only what changed is sent.
import { CustomView } from '@surface/domain/model';
import { viewUpdate } from '@surface/operations';
import { useSyncStore } from '@surface/sync-react';
import { Button, Dialog, toast } from '@surface/ui';
import { useState } from 'react';
import { useApp } from '../../app/context.js';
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

  const save = () => {
    if (trimmed === '') return;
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
      const failed = () => {
        toast({ tone: 'danger', message: 'The view could not be saved. Try again.' });
      };
      try {
        store.dispatch(viewUpdate, { view: viewId, ...changes }).then(undefined, failed);
      } catch (error) {
        if (error instanceof Error) toast({ tone: 'danger', message: error.message });
        else failed();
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
        <Button variant="primary" disabled={trimmed === ''} onClick={save}>
          Save view
        </Button>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            save();
          }
        }}
      >
        <ViewFields
          value={value}
          onChange={(patch) => {
            setValue((held) => ({ ...held, ...patch }));
          }}
          // A personal view's owner is always its creator, so it has no owner to pick.
          showOwner={initial.scope !== 'personal'}
          allowPersonal={mayMakePersonal}
        />
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
