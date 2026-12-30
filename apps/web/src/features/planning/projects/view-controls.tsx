// "Save view" and renaming a saved project view (SPEC-034 §3, AC-3).
import { viewUpdate } from '@surface/operations';
import {
  Button,
  Dialog,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  SegmentedControl,
} from '@surface/ui';
import { useState, type FormEvent } from 'react';
import { useApp } from '../../../app/context.js';
import { submitMutation, toastIfFailed } from '../../teams/submit.js';
import styles from './projects.module.css';

type Scope = 'personal' | 'workspace' | 'team';

export function SaveViewButton({
  teamKey,
  onSave,
}: {
  teamKey: string | null;
  onSave: (name: string, scope: Scope) => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [scope, setScope] = useState<Scope>('personal');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = name.trim();
    if (value === '') return;
    setOpen(false);
    onSave(value, scope);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger>
        <Button size="sm" variant="ghost">
          Save view
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label="Save view" align="end">
        <form className={styles.popoverForm} onSubmit={submit}>
          <Input
            label="View name"
            value={name}
            autoFocus
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
          <SegmentedControl
            aria-label="Who sees the view"
            size="sm"
            value={scope}
            onValueChange={setScope}
            options={[
              { value: 'personal', label: 'Only me' },
              { value: 'workspace', label: 'Everyone' },
              ...(teamKey === null
                ? []
                : [{ value: 'team' as const, label: `${teamKey} members` }]),
            ]}
          />
          <Button type="submit" size="sm" variant="primary">
            Save
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}

export function RenameViewDialog({
  viewId,
  name,
  onClose,
}: {
  viewId: string;
  name: string;
  onClose: () => void;
}) {
  const app = useApp();
  const [value, setValue] = useState(name);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const store = app.store;
    const next = value.trim();
    if (store === null || next === '') return;
    if (next !== name) {
      void submitMutation(store, viewUpdate, { view: viewId, name: next }).then(toastIfFailed);
    }
    onClose();
  };
  return (
    <Dialog
      open
      size="sm"
      title="Rename view"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <form className={styles.popoverForm} onSubmit={submit}>
        <Input
          label="View name"
          value={value}
          autoFocus
          onChange={(event) => {
            setValue(event.target.value);
          }}
        />
        <Button type="submit" variant="primary">
          Rename
        </Button>
      </form>
    </Dialog>
  );
}
