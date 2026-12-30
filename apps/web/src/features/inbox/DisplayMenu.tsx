// What the Inbox shows, kept per device (SPEC-040 §7; PLAN-040 S6).
import { IconButton, Popover, PopoverContent, PopoverTrigger, Switch } from '@surface/ui';
import { SlidersHorizontal } from 'lucide-react';
import { useCallback, useState } from 'react';
import { DEFAULT_DISPLAY, type InboxDisplay } from './inbox-model.js';
import styles from './Inbox.module.css';

const KEY = 'surface.inbox.display';

function read(): InboxDisplay {
  try {
    const stored = JSON.parse(window.localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>;
    const flag = (name: keyof InboxDisplay) => {
      const value = stored[name];
      return typeof value === 'boolean' ? value : DEFAULT_DISPLAY[name];
    };
    return {
      showRead: flag('showRead'),
      showSnoozed: flag('showSnoozed'),
      unreadFirst: flag('unreadFirst'),
    };
  } catch {
    return DEFAULT_DISPLAY;
  }
}

export function useInboxDisplay(): readonly [InboxDisplay, (next: InboxDisplay) => void] {
  const [display, setDisplay] = useState(read);
  const change = useCallback((next: InboxDisplay) => {
    setDisplay(next);
    try {
      window.localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // Private windows: the choice lasts as long as the page.
    }
  }, []);
  return [display, change];
}

const OPTIONS: readonly (readonly [keyof InboxDisplay, string])[] = [
  ['showRead', 'Show read'],
  ['showSnoozed', 'Show snoozed'],
  ['unreadFirst', 'Unread first'],
];

export function DisplayMenu({
  display,
  onChange,
  open,
  onOpenChange,
}: {
  display: InboxDisplay;
  onChange: (next: InboxDisplay) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger>
        <IconButton round aria-label="Display options" icon={<SlidersHorizontal />} />
      </PopoverTrigger>
      <PopoverContent aria-label="Display options" align="end">
        <div className={styles.options}>
          {OPTIONS.map(([name, label]) => (
            <div key={name} className={styles.option}>
              <span aria-hidden="true">{label}</span>
              <Switch
                aria-label={label}
                checked={display[name]}
                onCheckedChange={(checked) => onChange({ ...display, [name]: checked })}
              />
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
