// The snooze choices (SPEC-040 §4.5, §7; PLAN-040 S6): the named times in the user's zone, or a date
// and time. It takes the choices' callback only, so triage can use it too (PLAN-042 S5).
import {
  parseDueDate,
  SNOOZE_CHOICES,
  snoozeProblem,
  snoozeUntil,
  type SnoozeChoice,
} from '@surface/domain';
import { Button, DatePicker, Dialog, Input, PropertyPicker } from '@surface/ui';
import { useEffect, useRef, useState } from 'react';
import styles from './Inbox.module.css';

const LABELS: Readonly<Record<SnoozeChoice, string>> = {
  hour: 'In 1 hour',
  tomorrow: 'Tomorrow',
  nextWeek: 'Next week',
  month: 'In a month',
};

const CUSTOM = 'custom';
const END = 'end';

const pad = (value: number) => String(value).padStart(2, '0');
const localDay = (at: Date) => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;

const when = (at: Date) =>
  at.toLocaleString('en', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

export type SnoozeMenuProps = {
  open: boolean;
  onClose: () => void;
  /** Null ends the snooze. */
  onPick: (until: Date | null) => void;
  /** Once the dialog has closed and focus is restored. */
  onClosed?: () => void;
  /** Offers "Unsnooze". */
  snoozed?: boolean;
};

export function SnoozeMenu({ open, onClose, onClosed, ...props }: SnoozeMenuProps) {
  const [custom, setCustom] = useState(false);
  // Each opening starts at the choices. Not on unmount: the dialog's change of frame remounts
  // its content, which would send the second step straight back to the first.
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) setCustom(false);
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="Snooze until"
      {...(onClosed === undefined ? {} : { onClosed })}
      {...(custom ? {} : { variant: 'command' as const })}
    >
      <Choices {...props} onClose={onClose} custom={custom} onCustom={setCustom} />
    </Dialog>
  );
}

/** The dialog's content, which starts fresh each time it opens. */
function Choices({
  onClose,
  onPick,
  snoozed = false,
  custom,
  onCustom,
}: Pick<SnoozeMenuProps, 'onClose' | 'onPick' | 'snoozed'> & {
  custom: boolean;
  onCustom: (custom: boolean) => void;
}) {
  const [now] = useState(() => new Date());
  const [day, setDay] = useState(() => localDay(snoozeUntil('tomorrow', now)));
  const [time, setTime] = useState('09:00');
  const [problem, setProblem] = useState<string>();
  // The picker asks to close after every choice; "Custom" keeps the dialog for its second step.
  const stay = useRef(false);

  const pick = (until: Date | null) => {
    onPick(until);
    onClose();
  };
  const submit = () => {
    const clock = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(time.trim());
    if (clock === null) {
      setProblem('Type a time like 09:00');
      return;
    }
    const at = new Date(`${day}T${pad(Number(clock[1]))}:${clock[2]}:00`);
    const wrong = snoozeProblem(at.toISOString(), new Date());
    if (wrong !== undefined) {
      setProblem(wrong);
      return;
    }
    pick(at);
  };

  // The choice that led here is gone, so focus moves to the first thing to type.
  const timeField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (custom) timeField.current?.focus();
  }, [custom]);

  return (
    <>
      {custom ? (
        <form
          className={styles.custom}
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <DatePicker
            label="Date"
            value={day}
            today={localDay(now)}
            clearable={false}
            parse={(text) => parseDueDate(text, localDay(now))}
            onChange={(next) => {
              if (next !== null) setDay(next);
            }}
          />
          <div className={styles.time}>
            <span aria-hidden="true">Time</span>
            <Input
              ref={timeField}
              aria-label="Time"
              value={time}
              onChange={(event) => {
                setTime(event.target.value);
                setProblem(undefined);
              }}
            />
          </div>
          {problem !== undefined && (
            <p role="alert" className={styles.problem}>
              {problem}
            </p>
          )}
          <Button variant="primary" type="submit">
            Snooze
          </Button>
        </form>
      ) : (
        <div className={styles.choices}>
          <PropertyPicker
            mode="single"
            value={null}
            label="Snooze until"
            placeholder="Snooze until…"
            options={[
              ...(snoozed ? [{ id: END, label: 'Unsnooze' }] : []),
              ...SNOOZE_CHOICES.map((choice) => ({
                id: choice,
                label: `${LABELS[choice]}, ${when(snoozeUntil(choice, now))}`,
              })),
              { id: CUSTOM, label: 'Custom date and time…' },
            ]}
            onSelect={(id) => {
              if (id === CUSTOM) {
                stay.current = true;
                onCustom(true);
              } else if (id === END) pick(null);
              else pick(snoozeUntil(id as SnoozeChoice, new Date()));
            }}
            onClose={() => {
              if (!stay.current) onClose();
            }}
          />
        </div>
      )}
    </>
  );
}
