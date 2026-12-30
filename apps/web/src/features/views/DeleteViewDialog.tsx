// What a view's header menu and its row menu on the Views page share (SPEC-021 §3.4 item 4).
import { viewDelete } from '@surface/operations';
import { useSyncStore } from '@surface/sync-react';
import { Button, Dialog, DialogClose, toast } from '@surface/ui';
import { copyText } from '../members/reset-link.js';

export function copyViewUrl(path: string): void {
  const url = new URL(path, window.location.origin).href;
  void copyText(url, navigator.clipboard).then((ok) => {
    toast(
      ok
        ? { message: 'View URL copied.' }
        : { tone: 'danger', message: 'The URL could not be copied. Copy it from the address bar.' },
    );
  });
}

export function DeleteViewDialog(props: {
  readonly viewId: string;
  readonly name: string;
  /** A project view lists projects. */
  readonly lists?: 'issues' | 'projects';
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onDeleted?: () => void;
}) {
  const store = useSyncStore();
  const remove = () => {
    const failed = () => {
      toast({ tone: 'danger', message: 'The view could not be deleted. Try again.' });
    };
    try {
      store.dispatch(viewDelete, { view: props.viewId }).then(undefined, failed);
    } catch (error) {
      if (error instanceof Error) toast({ tone: 'danger', message: error.message });
      else failed();
      return;
    }
    props.onClose();
    props.onDeleted?.();
  };
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      title={`Delete ${props.name}?`}
      description={`The view is deleted for everyone, with their favorites of it. Its ${props.lists ?? 'issues'} are not deleted. This can't be undone.`}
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
  );
}
