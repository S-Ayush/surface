// The "Remove Ada?" step for a removal chosen in a menu (`remove-request.ts`).
import { Team, User } from '@surface/domain/model';
import { teamRemoveMember } from '@surface/operations';
import { Button, Dialog, DialogClose } from '@surface/ui';
import { useCallback, useSyncExternalStore } from 'react';
import { useApp, useObserved } from '../../app/context.js';
import { removeRequests } from './remove-request.js';
import { submitMutation, toastIfFailed } from './submit.js';

export function RemoveMemberDialog() {
  const app = useApp();
  const request = useSyncExternalStore(removeRequests.subscribe, removeRequests.snapshot);
  // The names as the replica holds them now; empty once the team or the person is gone.
  const names = useObserved(
    useCallback(() => {
      const pool = app.readyStore?.pool;
      if (pool === undefined || request === undefined) return '';
      const user = pool.get(User, request.userId)?.name;
      const team = pool.get(Team, request.teamId)?.key;
      return user === undefined || team === undefined ? '' : JSON.stringify([user, team]);
    }, [app, request]),
  );
  if (request === undefined || names === '') return null;
  const [user, team] = JSON.parse(names) as [string, string];
  const remove = () => {
    removeRequests.ask(undefined);
    const store = app.readyStore;
    if (store === null) return;
    void submitMutation(store, teamRemoveMember, {
      team: request.teamId,
      user: request.userId,
    }).then(toastIfFailed);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) removeRequests.ask(undefined);
      }}
      title={`Remove ${user}?`}
      description={`${user} is removed from ${team}.`}
      size="sm"
      footer={
        <>
          <DialogClose>
            <Button variant="ghost">Cancel</Button>
          </DialogClose>
          <Button variant="danger" onClick={remove}>
            Remove
          </Button>
        </>
      }
    />
  );
}
