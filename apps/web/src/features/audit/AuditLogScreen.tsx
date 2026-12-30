// Settings → Audit log, Admins only (SPEC-071 §7; PLAN-071 S4). Entries are read with
// `audit.list` and never enter the replica; names of people in the filter come from it. The
// filters live in the URL. Up and Down move between rows, Enter opens one.
import { User } from '@surface/domain/model';
import type { AuditEntryOutput } from '@surface/operations';
import {
  Avatar,
  Button,
  DatePicker,
  EmptyState,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  PropertyPicker,
  PropertyPill,
  Spinner,
  VisuallyHidden,
  type PropertyPickerOption,
} from '@surface/ui';
import { Link, useLocation, useRouter } from '@tanstack/react-router';
import { ScrollText } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useApp, useObserved } from '../../app/context.js';
import type { ScreenProps } from '../../app/screens.js';
import { localToday } from '../issues/useIssueRows.js';
import { useAuditApi } from './api.js';
import styles from './audit.module.css';
import {
  AUDIT_SOURCES,
  filterSearch,
  hasFilters,
  NO_FILTERS,
  parseFilters,
  parsePastDay,
  toInput,
  type AuditFilters,
  type AuditRange,
} from './filters.js';
import { AUDIT_LOADING, AuditLog, type AuditView } from './log.js';
import {
  details,
  EVENTS,
  localTime,
  person,
  sentence,
  SOURCE_LABEL,
  targetHref,
  utcTime,
  type NameOfUser,
} from './text.js';

export const AUDIT_EMPTY = 'No entries match.';
export const AUDIT_FOOTER = 'Entries are kept for one year.';

const ANY = 'any';

const RANGE_LABEL: Readonly<Record<AuditRange, string>> = {
  today: 'Today',
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  custom: 'Custom range',
};

/** A pill that opens its picker in a popover. */
function FilterPill({
  property,
  value,
  placeholder,
  children,
}: {
  property: string;
  value: string | null;
  placeholder: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger>
        <PropertyPill property={property} value={value} placeholder={placeholder} showPlaceholder />
      </PopoverTrigger>
      <PopoverContent aria-label={`Filter by ${property.toLowerCase()}`}>
        {children(() => setOpen(false))}
      </PopoverContent>
    </Popover>
  );
}

function DayPill({
  property,
  value,
  onChange,
}: {
  property: string;
  value: string | null;
  onChange: (date: string | null) => void;
}) {
  const today = localToday();
  return (
    <FilterPill
      property={property}
      value={value === null ? null : `${property.replace(' date', '')} ${value}`}
      placeholder={property}
    >
      {(close) => (
        <DatePicker
          value={value}
          today={today}
          parse={(text) => parsePastDay(text, today)}
          placeholder="Try yesterday or nov 1"
          problemText="Not a past date. Try yesterday, last friday, nov 1 or 2026-11-01."
          label={property}
          clearable={false}
          onChange={onChange}
          onClose={close}
        />
      )}
    </FilterPill>
  );
}

function IpFilter({ value, onChange }: { value: string; onChange: (ip: string) => void }) {
  const [text, setText] = useState(value);
  // The URL wins when it changes (Clear filters, Back).
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setText(value);
  }
  const apply = () => {
    if (text.trim() !== value) onChange(text.trim());
  };
  return (
    <form
      className={styles.ip}
      onSubmit={(event) => {
        event.preventDefault();
        apply();
      }}
    >
      <Input
        aria-label="IP address"
        placeholder="IP address"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={apply}
      />
    </form>
  );
}

function Filters({
  filters,
  onChange,
}: {
  filters: AuditFilters;
  onChange: (filters: AuditFilters) => void;
}) {
  const app = useApp();
  const people = useObserved(
    useCallback(() => {
      const store = app.store;
      if (store === null || store.status !== 'ready') return [];
      return store.pool
        .all(User)
        .map((user) => ({ id: user.id, name: user.name, email: user.email }))
        .sort((a, b) => a.name.localeCompare(b.name));
    }, [app]),
  );
  const personOptions: PropertyPickerOption[] = [
    { id: ANY, label: 'Anyone' },
    ...people.map((p) => ({
      id: p.id,
      label: p.name,
      keywords: p.email,
      icon: <Avatar name={p.name} size={16} />,
    })),
  ];
  const eventOptions = Object.entries(EVENTS).map(([id, { name }]) => ({ id, label: name }));
  const events =
    filters.actions.length === 0
      ? null
      : filters.actions.length === 1 && filters.actions[0] !== undefined
        ? EVENTS[filters.actions[0]].name
        : `${filters.actions.length} events`;

  return (
    <div className={styles.filters} role="group" aria-label="Filters">
      <FilterPill property="Event" value={events} placeholder="Event">
        {(close) => (
          <PropertyPicker
            mode="multi"
            label="Filter by event"
            options={eventOptions}
            values={filters.actions}
            onApply={(ids) =>
              onChange({
                ...filters,
                actions: parseFilters(`?event=${ids.join(',')}`).actions,
              })
            }
            onClose={close}
          />
        )}
      </FilterPill>
      <FilterPill
        property="Person"
        value={
          filters.actor === null
            ? null
            : (people.find((p) => p.id === filters.actor)?.name ?? 'Unknown')
        }
        placeholder="Person"
      >
        {(close) => (
          <PropertyPicker
            mode="single"
            label="Filter by person"
            options={personOptions}
            value={filters.actor ?? ANY}
            onSelect={(id) => {
              onChange({ ...filters, actor: id === ANY ? null : id });
              close();
            }}
            onClose={close}
          />
        )}
      </FilterPill>
      <FilterPill
        property="Source"
        value={filters.source === null ? null : SOURCE_LABEL[filters.source]}
        placeholder="Source"
      >
        {(close) => (
          <PropertyPicker
            mode="single"
            label="Filter by source"
            options={[
              { id: ANY, label: 'Any source' },
              ...AUDIT_SOURCES.map((id) => ({ id, label: SOURCE_LABEL[id] })),
            ]}
            value={filters.source ?? ANY}
            onSelect={(id) => {
              onChange({ ...filters, source: parseFilters(`?source=${id}`).source });
              close();
            }}
            onClose={close}
          />
        )}
      </FilterPill>
      <FilterPill
        property="Date"
        value={filters.range === null ? null : RANGE_LABEL[filters.range]}
        placeholder="Date"
      >
        {(close) => (
          <PropertyPicker
            mode="single"
            label="Filter by date"
            options={[
              { id: ANY, label: 'Any time' },
              ...Object.entries(RANGE_LABEL).map(([id, name]) => ({ id, label: name })),
            ]}
            value={filters.range ?? ANY}
            onSelect={(id) => {
              onChange({ ...filters, range: parseFilters(`?date=${id}`).range });
              close();
            }}
            onClose={close}
          />
        )}
      </FilterPill>
      {filters.range === 'custom' && (
        <>
          <DayPill
            property="From date"
            value={filters.from}
            onChange={(from) => onChange({ ...filters, from })}
          />
          <DayPill
            property="To date"
            value={filters.to}
            onChange={(to) => onChange({ ...filters, to })}
          />
        </>
      )}
      <IpFilter value={filters.ip} onChange={(ip) => onChange({ ...filters, ip })} />
      {hasFilters(filters) && (
        <Button variant="ghost" size="sm" onClick={() => onChange(NO_FILTERS)}>
          Clear filters
        </Button>
      )}
    </div>
  );
}

function Details({ entry, nameOf }: { entry: AuditEntryOutput; nameOf: NameOfUser }) {
  const href = targetHref(entry);
  const target = entry.target;
  const rows: [string, ReactNode][] = [
    ['Time', utcTime(entry.occurredAt)],
    ['Event', `${sentence(entry, nameOf)} (${entry.action})`],
    ['Person', person(entry)],
    ['Source', SOURCE_LABEL[entry.actorKind]],
  ];
  if (entry.ip !== null) rows.push(['IP address', entry.ip]);
  if (entry.apiKeyId !== null) rows.push(['API key id', entry.apiKeyId]);
  if (target !== null) {
    const name = target.label ?? `Deleted ${target.type === 'api_key' ? 'API key' : target.type}`;
    rows.push([
      'Target',
      href === undefined ? (
        name
      ) : (
        <Link to={href} className={styles.link}>
          {name}
        </Link>
      ),
    ]);
  }
  const extra = details(entry);
  if (extra !== '') rows.push(['Details', extra]);
  return (
    <dl className={styles.detail}>
      {rows.map(([term, value]) => (
        <div key={term} className={styles.pair}>
          <dt>{term}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Up, Down, Home and End move between the rows' buttons. */
function moveBetweenRows(event: KeyboardEvent<HTMLUListElement>): void {
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('button[data-audit-row]')];
  const at = rows.findIndex((row) => row === event.target);
  if (at < 0) return;
  const next = {
    ArrowDown: at + 1,
    ArrowUp: at - 1,
    Home: 0,
    End: rows.length - 1,
  }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  rows[next]?.focus();
}

/** A value of a row, read with its column's name: the column headings are only for the eyes. */
function Cell({
  column,
  value,
  className,
}: {
  column: string;
  value: string | null;
  className: string | undefined;
}) {
  return (
    <span className={className}>
      {value !== null && value !== '' && <VisuallyHidden>{`${column}: `}</VisuallyHidden>}
      {value}
    </span>
  );
}

export function AuditList({
  entries,
  nameOf,
  now,
}: {
  entries: readonly AuditEntryOutput[];
  nameOf: NameOfUser;
  now: Date;
}) {
  const [open, setOpen] = useState<string>();
  return (
    <div className={styles.table}>
      <div className={styles.head} aria-hidden="true">
        <span>Time</span>
        <span>Person</span>
        <span>Event</span>
        <span>Details</span>
        <span>Source</span>
        <span>IP</span>
      </div>
      <ul className={styles.rows} aria-label="Audit log entries" onKeyDown={moveBetweenRows}>
        {entries.map((entry) => (
          <li key={entry.id}>
            <button
              type="button"
              data-audit-row
              className={styles.row}
              aria-expanded={open === entry.id}
              onClick={() => setOpen(open === entry.id ? undefined : entry.id)}
            >
              <span className={styles.time}>
                <VisuallyHidden>Time: </VisuallyHidden>
                <time dateTime={entry.occurredAt} title={utcTime(entry.occurredAt)}>
                  {localTime(entry.occurredAt, now)}
                </time>
              </span>
              <Cell column="Person" value={person(entry)} className={styles.person} />
              <Cell column="Event" value={sentence(entry, nameOf)} className={styles.event} />
              <Cell column="Details" value={details(entry)} className={styles.extra} />
              <Cell
                column="Source"
                value={SOURCE_LABEL[entry.actorKind]}
                className={styles.source}
              />
              <Cell column="IP address" value={entry.ip} className={styles.address} />
            </button>
            {open === entry.id && <Details entry={entry} nameOf={nameOf} />}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Why the list couldn't be read, in the server's words when it has some. */
export function AuditProblem({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className={styles.problem}>
      <p role="alert">{message}</p>
      <Button size="sm" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

export function AuditLogScreen(_props: ScreenProps) {
  const app = useApp();
  const api = useAuditApi();
  const router = useRouter();
  const search = useLocation({ select: (location) => location.searchStr });
  const pathname = useLocation({ select: (location) => location.pathname });
  const filters = useMemo(() => parseFilters(search), [search]);
  const [view, setView] = useState<AuditView>(AUDIT_LOADING);
  const log = useMemo(() => new AuditLog(api, setView), [api]);
  // Keyed by what is asked, so typing in the address bar or Back reloads, and nothing else does.
  const asked = filterSearch(filters);
  useEffect(() => {
    void log.load(toInput(parseFilters(asked), new Date()));
  }, [log, asked]);
  const nameOf = useCallback<NameOfUser>(
    (id) => app.store?.pool.all(User).find((user) => user.id === id)?.name,
    [app],
  );
  const setFilters = (next: AuditFilters) =>
    router.history.replace(`${pathname}${filterSearch(next)}`);

  return (
    <>
      <Filters filters={filters} onChange={setFilters} />
      {view.error !== null && (
        <AuditProblem message={view.error} onRetry={() => void log.retry()} />
      )}
      {view.entries === null ? (
        view.loading && <Spinner />
      ) : view.entries.length === 0 ? (
        <EmptyState icon={<ScrollText aria-hidden="true" />} title={AUDIT_EMPTY} />
      ) : (
        <AuditList entries={view.entries} nameOf={nameOf} now={new Date()} />
      )}
      {view.cursor !== null && (
        <div className={styles.more}>
          <Button disabled={view.loading} onClick={() => void log.more()}>
            Load more
          </Button>
        </div>
      )}
      <p className={styles.footer}>{AUDIT_FOOTER}</p>
    </>
  );
}
