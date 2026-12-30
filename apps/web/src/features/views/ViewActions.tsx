// What the header of a saved view offers (SPEC-021 §3.4; PLAN-021 S18): Save and Clear while the
// bar differs from the view, and a menu to rename it, save a copy or delete it.
import { chipsFromFilter, storedFilter, urlFilterFor, type Chip } from '@surface/domain';
import { viewUpdate } from '@surface/operations';
import { useSyncStore } from '@surface/sync-react';
import { Button, IconButton, Menu, toast } from '@surface/ui';
import { useNavigate } from '@tanstack/react-router';
import { MoreHorizontal } from 'lucide-react';
import { useState } from 'react';
import { useApp } from '../../app/context.js';
import { EditViewDialog } from './EditViewDialog.js';
import { cleanForSave, EMPTY_CONDITION_MESSAGE, scopeProblem } from './view-cleanup.js';
import type { SavedViewRef } from './saved-view.js';
import { copyViewUrl, DeleteViewDialog } from './DeleteViewDialog.js';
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
                const scope = view.scope === 'team' ? (view.teamId ?? 'workspace') : view.scope;
                const problem = scopeProblem(replica.pool, cleaned.filter, null, scope);
                if (problem !== undefined) {
                  toast({ tone: 'danger', message: problem });
                  return;
                }
                const sent = send(
                  () => store.dispatch(viewUpdate, { view: view.id, filters: cleaned.filter }),
                  'The view could not be saved. Try again.',
                );
                if (sent && cleaned.note !== undefined) {
                  toast({ message: cleaned.note });
                  // The bar shows what was saved, without the dropped values.
                  props.setChips(chipsFromFilter(cleaned.filter));
                }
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
          {
            type: 'item',
            label: 'Copy view URL',
            onSelect: () => {
              copyViewUrl(viewPath(view.id));
            },
          },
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
      <DeleteViewDialog
        viewId={view.id}
        name={view.name}
        open={dialog === 'delete'}
        onClose={() => {
          setDialog(null);
        }}
        onDeleted={() => {
          const back = props.teamKey === undefined ? '/views' : teamTabPath(props.teamKey, 'all');
          void navigate({ href: back, replace: true });
        }}
      />
    </>
  );
}
