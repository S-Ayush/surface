// What the header of a saved view offers (SPEC-021 §3.4; PLAN-021 S18): Save and Clear while the
// bar differs from the view, and a menu to rename it, save a copy or delete it.
import { chipsFromFilter, storedFilter, urlFilterFor, type Chip } from '@surface/domain';
import { viewDelete, viewUpdate } from '@surface/operations';
import { useSyncStore } from '@surface/sync-react';
import { Button, Dialog, DialogClose, IconButton, Menu, toast } from '@surface/ui';
import { useNavigate } from '@tanstack/react-router';
import { MoreHorizontal } from 'lucide-react';
import { useState } from 'react';
import { useApp } from '../../app/context.js';
import { EditViewDialog } from './EditViewDialog.js';
import { cleanForSave, EMPTY_CONDITION_MESSAGE } from './view-cleanup.js';
import type { SavedViewRef } from './saved-view.js';
import { copyText } from '../members/reset-link.js';
import { teamTabPath, viewPath } from './team-tab-paths.js';

export interface ViewActionsProps {
  readonly view: SavedViewRef;
  /** A team view's team; a workspace or personal view has none. */
  readonly teamKey?: string | undefined;
  readonly chips: readonly Chip[];
  readonly setChips: (next: readonly Chip[]) => void;
  /** A chip the bar can't read: nothing is saved until it is gone. */
  readonly unreadable: boolean;
  readonly onSaveAsNew: () => void;
  readonly onDuplicate: () => void;
}

export function ViewActions(props: ViewActionsProps) {
  const { view, chips } = props;
  const app = useApp();
  const store = useSyncStore();
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<'edit' | 'delete' | null>(null);

  const changed = urlFilterFor(chips, view.filters) !== undefined;
  // The server decides; this only keeps the item out of the menu of someone it would refuse.
  const mayDelete = view.ownerId === app.session?.userId || app.isAdmin() === true;

  const send = (run: () => Promise<unknown>, message: string): boolean => {
    const failed = () => {
      toast({ tone: 'danger', message });
    };
    try {
      run().then(undefined, failed);
      return true;
    } catch (error) {
      toast({ tone: 'danger', message: error instanceof Error ? error.message : message });
      return false;
    }
  };

  const remove = () => {
    if (
      send(
        () => store.dispatch(viewDelete, { view: view.id }),
        'The view could not be deleted. Try again.',
      )
    ) {
      setDialog(null);
      const back = props.teamKey === undefined ? '/views' : teamTabPath(props.teamKey, 'all');
      void navigate({ href: back, replace: true });
    }
  };
  const copyUrl = () => {
    const url = new URL(viewPath(view.id), window.location.origin).href;
    void copyText(url, navigator.clipboard).then((ok) => {
      toast(
        ok
          ? { message: 'View URL copied.' }
          : {
              tone: 'danger',
              message: 'The URL could not be copied. Copy it from the address bar.',
            },
      );
    });
  };
  // After the menu has closed, so its focus return doesn't take focus from the dialog.
  const later = (run: () => void) => () => {
    window.setTimeout(run, 0);
  };

  return (
    <>
      {changed && (
        <>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              props.setChips(chipsFromFilter(view.filters));
            }}
          >
            Clear
          </Button>
          {!props.unreadable && (
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                const replica = app.readyStore;
                if (replica === null) return;
                const cleaned = cleanForSave(replica.pool, storedFilter(chips));
                if (cleaned.blocked) {
                  toast({ tone: 'danger', message: EMPTY_CONDITION_MESSAGE });
                  return;
                }
                const sent = send(
                  () => store.dispatch(viewUpdate, { view: view.id, filters: cleaned.filter }),
                  'The view could not be saved. Try again.',
                );
                if (sent && cleaned.note !== undefined) toast({ message: cleaned.note });
              }}
            >
              Save
            </Button>
          )}
        </>
      )}
      <Menu
        align="end"
        trigger={<IconButton size="sm" icon={<MoreHorizontal />} aria-label="View actions" />}
        items={[
          {
            type: 'item',
            label: 'Edit view…',
            onSelect: later(() => {
              setDialog('edit');
            }),
          },
          {
            type: 'item',
            label: 'Save as new view…',
            disabled: props.unreadable,
            onSelect: later(props.onSaveAsNew),
          },
          { type: 'item', label: 'Duplicate view…', onSelect: later(props.onDuplicate) },
          { type: 'item', label: 'Copy view URL', onSelect: copyUrl },
          ...(mayDelete
            ? ([
                { type: 'separator' },
                {
                  type: 'item',
                  label: 'Delete view…',
                  onSelect: later(() => {
                    setDialog('delete');
                  }),
                },
              ] as const)
            : []),
        ]}
      />
      {dialog === 'edit' && (
        <EditViewDialog
          viewId={view.id}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
      <Dialog
        open={dialog === 'delete'}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        title={`Delete ${view.name}?`}
        description="The view is deleted for everyone, with their favorites of it. Its issues are not deleted. This can't be undone."
        size="sm"
        footer={
          <>
            <DialogClose>
              <Button>Cancel</Button>
            </DialogClose>
            <Button variant="danger" onClick={remove}>
              Delete view
            </Button>
          </>
        }
      />
    </>
  );
}
