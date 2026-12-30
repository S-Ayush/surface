// "Show all": each issue a bulk change skipped, with the server's reason (SPEC-022 §3.2 item 5).
import { Button, Dialog, DialogClose } from '@surface/ui';
import { useSyncExternalStore } from 'react';
import { skippedList } from './bulk-skipped.js';
import styles from './BulkSkippedDialog.module.css';

export function BulkSkippedDialog() {
  const list = useSyncExternalStore(
    skippedList.subscribe,
    skippedList.snapshot,
    skippedList.snapshot,
  );
  if (list === undefined) return null;
  const close = () => {
    skippedList.show(undefined);
  };
  const { onUndo } = list;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title="Issues that weren't changed"
      description={list.message}
      footer={
        <>
          {onUndo !== undefined && (
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                close();
                onUndo();
              }}
            >
              Undo the others
            </Button>
          )}
          <DialogClose>
            <Button variant="primary">Close</Button>
          </DialogClose>
        </>
      }
    >
      <ul className={styles.list}>
        {list.rows.map((row, at) => (
          <li key={`${row.name}:${String(at)}`} className={styles.row}>
            <span className={styles.name}>{row.name}</span>
            <span>{row.reason}</span>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
