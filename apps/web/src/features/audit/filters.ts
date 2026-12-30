// The audit page's filters (SPEC-071 §7): kept in the URL, turned into `audit.list` input.
import {
  AUDIT_ACTIONS,
  AUDIT_ACTOR_KINDS,
  parseDueDate,
  type AuditAction,
  type AuditActorKind,
} from '@surface/domain';
import type { auditList, InputOf } from '@surface/operations';

export type AuditListInput = InputOf<typeof auditList>;

/** Anonymous entries show as Web and have no source of their own to filter by. */
export type AuditSource = Exclude<AuditActorKind, 'anonymous'>;
export const AUDIT_SOURCES: readonly AuditSource[] = AUDIT_ACTOR_KINDS.filter(
  (kind): kind is AuditSource => kind !== 'anonymous',
);

export const AUDIT_RANGES = ['today', '7d', '30d', 'custom'] as const;
export type AuditRange = (typeof AUDIT_RANGES)[number];

/**
 * A typed day for the range. The log is about the past, so a day given without a year ("nov 1") is
 * the last one, not the next one a due date would mean.
 */
export function parsePastDay(text: string, today: string): string | null {
  const day = parseDueDate(text, today);
  if (day === null || day <= today || /\d{4}/.test(text)) return day;
  return parseDueDate(`${String(Number(day.slice(0, 4)) - 1)}${day.slice(4)}`, today);
}

export type AuditFilters = {
  readonly actions: readonly AuditAction[];
  readonly actor: string | null;
  readonly source: AuditSource | null;
  readonly range: AuditRange | null;
  /** `YYYY-MM-DD`, for a custom range; both ends included. */
  readonly from: string | null;
  readonly to: string | null;
  readonly ip: string;
};

export const NO_FILTERS: AuditFilters = {
  actions: [],
  actor: null,
  source: null,
  range: null,
  from: null,
  to: null,
  ip: '',
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const day = (value: string | null): string | null =>
  value !== null && DATE.test(value) && parseDueDate(value, value) !== null ? value : null;

const oneOf = <T extends string>(values: readonly T[], value: string | null): T | null =>
  values.find((candidate) => candidate === value) ?? null;

/** Reads the query string. Anything unknown is left out, so an edited address still works. */
export function parseFilters(search: string): AuditFilters {
  const params = new URLSearchParams(search);
  const asked = (params.get('event') ?? '').split(',');
  return {
    actions: AUDIT_ACTIONS.filter((action) => asked.includes(action)),
    actor: params.get('person'),
    source: oneOf(AUDIT_SOURCES, params.get('source')),
    range: oneOf(AUDIT_RANGES, params.get('date')),
    from: day(params.get('from')),
    to: day(params.get('to')),
    ip: params.get('ip') ?? '',
  };
}

/** The query string of `filters`, with its `?`, or an empty string. */
export function filterSearch(filters: AuditFilters): string {
  const params = new URLSearchParams();
  if (filters.actions.length > 0) params.set('event', filters.actions.join(','));
  if (filters.actor !== null) params.set('person', filters.actor);
  if (filters.source !== null) params.set('source', filters.source);
  if (filters.range !== null) params.set('date', filters.range);
  if (filters.range === 'custom') {
    if (filters.from !== null) params.set('from', filters.from);
    if (filters.to !== null) params.set('to', filters.to);
  }
  if (filters.ip !== '') params.set('ip', filters.ip);
  const text = params.toString();
  return text === '' ? '' : `?${text}`;
}

export const hasFilters = (filters: AuditFilters): boolean => filterSearch(filters) !== '';

/** Local midnight of `YYYY-MM-DD`, `plus` days later. */
function midnight(date: string, plus = 0): string {
  const [y = 0, m = 1, d = 1] = date.split('-').map(Number);
  return new Date(y, m - 1, d + plus).toISOString();
}

const localDay = (now: Date, back: number): string => {
  const then = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${then.getFullYear()}-${two(then.getMonth() + 1)}-${two(then.getDate())}`;
};

/** The `audit.list` input: dates are the viewer's local days, and `to` is exclusive. */
export function toInput(filters: AuditFilters, now: Date): AuditListInput {
  const { actions, actor, source, range, from, to, ip } = filters;
  const back = { today: 0, '7d': 6, '30d': 29 } as const;
  return {
    ...(actions.length > 0 ? { actions: [...actions] } : {}),
    ...(actor === null ? {} : { actor }),
    ...(source === null ? {} : { actorKind: source }),
    ...(range !== null && range !== 'custom' ? { from: midnight(localDay(now, back[range])) } : {}),
    ...(range === 'custom' && from !== null ? { from: midnight(from) } : {}),
    ...(range === 'custom' && to !== null ? { to: midnight(to, 1) } : {}),
    ...(ip.trim() === '' ? {} : { ip: ip.trim() }),
  };
}
