// The property pills of a project: each opens its picker in a popover. The new-project dialog,
// the overview and the Properties card all use these.
import {
  parseDueDate,
  PRIORITIES,
  PROJECT_STATUSES,
  PROJECT_STATUS_NAMES,
  type ProjectStatus,
} from '@surface/domain';
import {
  Avatar,
  DatePicker,
  Popover,
  PopoverContent,
  PopoverTrigger,
  PriorityIcon,
  PropertyPicker,
  PropertyPill,
  StatusIcon,
  type PropertyPickerOption,
} from '@surface/ui';
import { CalendarDays, CalendarCheck, Users, UsersRound, UserRound } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { localToday } from '../../issues/useIssueRows.js';
import { dayLabel, priorityName, priorityValue, STATUS_GLYPHS } from './format.js';

type Variant = 'inline' | 'panel';

export interface Person {
  readonly id: string;
  readonly name: string;
}

const NONE = 'none';

function PickerPill({
  property,
  value,
  icon,
  placeholder,
  label,
  variant = 'inline',
  picker,
}: {
  property: string;
  value: string | null;
  icon: ReactNode;
  placeholder?: string;
  label: string;
  variant?: Variant | undefined;
  picker: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger>
        <PropertyPill
          property={property}
          value={value}
          icon={icon}
          variant={variant}
          showPlaceholder
          {...(placeholder === undefined ? {} : { placeholder })}
        />
      </PopoverTrigger>
      <PopoverContent aria-label={label}>
        {picker(() => {
          setOpen(false);
        })}
      </PopoverContent>
    </Popover>
  );
}

export const statusIcon = (status: ProjectStatus) => (
  <StatusIcon category={STATUS_GLYPHS[status].category} color={STATUS_GLYPHS[status].color} />
);

export function StatusPill(props: {
  value: ProjectStatus;
  onChange: (status: ProjectStatus) => void;
  variant?: Variant;
}) {
  return (
    <PickerPill
      property="Status"
      label="Change status"
      variant={props.variant}
      value={PROJECT_STATUS_NAMES[props.value]}
      icon={statusIcon(props.value)}
      picker={(close) => (
        <PropertyPicker
          mode="single"
          label="Change status"
          value={props.value}
          options={PROJECT_STATUSES.map((s) => ({
            id: s,
            label: PROJECT_STATUS_NAMES[s],
            icon: statusIcon(s),
          }))}
          onSelect={(id) => {
            const status = PROJECT_STATUSES.find((s) => s === id);
            if (status !== undefined) props.onChange(status);
          }}
          onClose={close}
        />
      )}
    />
  );
}

export function PriorityPill(props: {
  value: number;
  onChange: (priority: number) => void;
  variant?: Variant;
}) {
  return (
    <PickerPill
      property="Priority"
      label="Change priority"
      variant={props.variant}
      value={priorityName(props.value)}
      icon={<PriorityIcon priority={priorityValue(props.value)} />}
      picker={(close) => (
        <PropertyPicker
          mode="single"
          label="Change priority"
          value={String(props.value)}
          options={PRIORITIES.map((p) => ({
            id: String(p.value),
            label: p.label,
            icon: <PriorityIcon priority={p.value} />,
          }))}
          onSelect={(id) => {
            props.onChange(Number(id));
          }}
          onClose={close}
        />
      )}
    />
  );
}

const personOptions = (users: readonly Person[]): PropertyPickerOption[] =>
  users.map((u) => ({ id: u.id, label: u.name, icon: <Avatar name={u.name} size={16} /> }));

export function LeadPill(props: {
  value: string | null;
  users: readonly Person[];
  onChange: (lead: string | null) => void;
  variant?: Variant;
}) {
  const lead = props.users.find((u) => u.id === props.value);
  return (
    <PickerPill
      property="Lead"
      label="Change lead"
      placeholder="Lead"
      variant={props.variant}
      value={lead?.name ?? null}
      icon={lead ? <Avatar name={lead.name} size={16} /> : <UserRound aria-hidden size={16} />}
      picker={(close) => (
        <PropertyPicker
          mode="single"
          label="Change lead"
          value={props.value ?? NONE}
          options={[{ id: NONE, label: 'No lead' }, ...personOptions(props.users)]}
          onSelect={(id) => {
            props.onChange(id === NONE ? null : id);
          }}
          onClose={close}
        />
      )}
    />
  );
}

function summary(names: readonly string[], noun: string): string | null {
  if (names.length === 0) return null;
  return names.length <= 2 ? names.join(', ') : `${String(names.length)} ${noun}`;
}

export function MembersPill(props: {
  values: readonly string[];
  users: readonly Person[];
  onApply: (ids: readonly string[]) => void;
  variant?: Variant;
}) {
  const names = props.users.filter((u) => props.values.includes(u.id)).map((u) => u.name);
  return (
    <PickerPill
      property="Members"
      label="Change members"
      placeholder="Members"
      variant={props.variant}
      value={summary(names, 'members')}
      icon={<UsersRound aria-hidden size={16} />}
      picker={(close) => (
        <PropertyPicker
          mode="multi"
          label="Change members"
          values={props.values}
          options={personOptions(props.users)}
          onApply={props.onApply}
          onClose={close}
        />
      )}
    />
  );
}

export function TeamsPill(props: {
  values: readonly string[];
  teams: readonly Person[];
  onApply: (ids: readonly string[]) => void;
  variant?: Variant;
}) {
  const names = props.teams.filter((t) => props.values.includes(t.id)).map((t) => t.name);
  return (
    <PickerPill
      property="Teams"
      label="Change teams"
      placeholder="Teams"
      variant={props.variant}
      value={summary(names, 'teams')}
      icon={<Users aria-hidden size={16} />}
      picker={(close) => (
        <PropertyPicker
          mode="multi"
          label="Change teams"
          values={props.values}
          options={props.teams.map((t) => ({ id: t.id, label: t.name }))}
          onApply={props.onApply}
          onClose={close}
        />
      )}
    />
  );
}

export function DatePill(props: {
  property: 'Start date' | 'Target date';
  /** The pill's text while unset. */
  placeholder?: string;
  value: string | null;
  onChange: (date: string | null) => void;
  variant?: Variant;
}) {
  const today = localToday();
  const Icon = props.property === 'Start date' ? CalendarDays : CalendarCheck;
  return (
    <PickerPill
      property={props.property}
      label={`Change ${props.property.toLowerCase()}`}
      placeholder={props.placeholder ?? props.property}
      variant={props.variant}
      value={props.value === null ? null : dayLabel(props.value, today)}
      icon={<Icon aria-hidden size={16} />}
      picker={(close) => (
        <DatePicker
          value={props.value}
          today={today}
          parse={(text) => parseDueDate(text, today)}
          onChange={props.onChange}
          onClose={close}
        />
      )}
    />
  );
}

/** The one team that leads a new project. */
export function LeadTeamPill(props: {
  value: string;
  teams: readonly Person[];
  onChange: (team: string) => void;
}) {
  return (
    <PickerPill
      property="Lead team"
      label="Change lead team"
      value={props.teams.find((t) => t.id === props.value)?.name ?? null}
      icon={<Users aria-hidden size={16} />}
      picker={(close) => (
        <PropertyPicker
          mode="single"
          label="Change lead team"
          value={props.value}
          options={props.teams.map((t) => ({ id: t.id, label: t.name }))}
          onSelect={props.onChange}
          onClose={close}
        />
      )}
    />
  );
}
