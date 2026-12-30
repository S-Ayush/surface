// SPEC-071 AC-9, E-5, E-9, §7: the page's filters, sentences and list behaviour, without a browser.
import { userActor, AUDIT_ACTIONS } from '@surface/domain';
import type { AuditEntryOutput } from '@surface/operations';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AuditList, AuditProblem } from '../src/features/audit/AuditLogScreen.js';
import { settingsNav, SETTINGS } from '../src/app/settings.js';
import { OPEN_AUDIT_LOG } from '../src/command-menu/sources/navigation.js';
import type { CommandContext } from '../src/command-menu/model.js';
import { httpAuditApi, type AuditApi } from '../src/features/audit/api.js';
import {
  filterSearch,
  hasFilters,
  NO_FILTERS,
  parseFilters,
  toInput,
  parsePastDay,
} from '../src/features/audit/filters.js';
import { AuditLog, type AuditView } from '../src/features/audit/log.js';
import {
  details,
  EVENTS,
  HIDDEN_DETAILS,
  person,
  sentence,
  targetHref,
  utcTime,
} from '../src/features/audit/text.js';

const ID = '01930000-0000-7000-8000-000000000001';
const ANA = '01930000-0000-7000-8000-000000000002';

const entry = (over: Partial<AuditEntryOutput>): AuditEntryOutput => ({
  id: ID,
  occurredAt: '2026-12-30T10:00:00.000Z',
  action: 'auth.login',
  actorKind: 'user',
  actor: { id: ID, name: 'Ada' },
  apiKeyId: null,
  ip: null,
  target: null,
  data: {},
  detailHidden: false,
  ...over,
});
const nameOf = (id: string) => (id === ANA ? 'Ana Ruiz' : undefined);
const say = (over: Partial<AuditEntryOutput>) => sentence(entry(over), nameOf);

describe('sentences', () => {
  it('has one for every action', () => {
    for (const action of AUDIT_ACTIONS) {
      expect(say({ action }), action).not.toBe('');
      expect(EVENTS[action].name, action).not.toBe('');
    }
  });

  it('names the person and the team', () => {
    const target = { type: 'user', id: ANA, label: 'Ana Ruiz' } as const;
    expect(say({ action: 'user.deactivated', target })).toBe('Deactivated Ana Ruiz');
    const team = { type: 'team', id: ID, label: 'ENG' } as const;
    expect(say({ action: 'team.privacy_changed', target: team, data: { private: true } })).toBe(
      'Made ENG private',
    );
    expect(say({ action: 'team.member_added', target: team, data: { userId: ANA } })).toBe(
      'Added Ana Ruiz to ENG',
    );
  });

  it('says a purged target is deleted, and shows an unknown action by its name (E-9)', () => {
    const target = { type: 'issue', id: ID, label: null } as const;
    expect(say({ action: 'issue.purged', target })).toBe('Permanently deleted an issue');
    expect(say({ action: 'team.archived' })).toBe('team.archived');
  });

  it('gives a hidden entry only its event', () => {
    const hidden = entry({ action: 'issue.purged', detailHidden: true });
    expect(sentence(hidden, nameOf)).toBe('Issue permanently deleted');
    expect(details(hidden)).toBe(HIDDEN_DETAILS);
    expect(targetHref(hidden)).toBeUndefined();
  });

  it('calls an unknown account “Unknown” and a job “Surface”', () => {
    expect(person(entry({ actor: null, actorKind: 'anonymous' }))).toBe('Unknown');
    expect(person(entry({ actor: null, actorKind: 'system' }))).toBe('Surface');
  });

  it('links a target that still exists, and puts UTC in the tooltip', () => {
    const issue = { type: 'issue', id: ID, label: 'ENG-4' } as const;
    expect(targetHref(entry({ target: issue }))).toBe('/issue/ENG-4');
    expect(targetHref(entry({ target: { ...issue, label: null } }))).toBeUndefined();
    expect(utcTime('2026-12-30T10:00:01.500Z')).toBe('2026-12-30 10:00:01 UTC');
  });
});

describe('filters', () => {
  it('round-trips through the URL and ignores what it doesn’t know', () => {
    const filters = {
      ...NO_FILTERS,
      actions: ['auth.login', 'auth.login_failed'] as const,
      actor: ID,
      source: 'mcp' as const,
      range: 'custom' as const,
      from: '2026-12-01',
      to: '2026-12-02',
      ip: '10.0.0.1',
    };
    expect(parseFilters(filterSearch(filters))).toEqual(filters);
    expect(parseFilters('?event=nope&source=anonymous&date=year&from=2026-02-31')).toEqual(
      NO_FILTERS,
    );
    expect(hasFilters(NO_FILTERS)).toBe(false);
  });

  it('turns local days into a range whose end is exclusive', () => {
    const input = toInput(
      { ...NO_FILTERS, range: 'custom', from: '2026-12-01', to: '2026-12-02' },
      new Date(2026, 11, 30, 15),
    );
    expect(input.from).toBe(new Date(2026, 11, 1).toISOString());
    expect(input.to).toBe(new Date(2026, 11, 3).toISOString());
    expect(toInput({ ...NO_FILTERS, range: '7d' }, new Date(2026, 11, 30, 15)).from).toBe(
      new Date(2026, 11, 24).toISOString(),
    );
    expect(toInput(NO_FILTERS, new Date())).toEqual({});
  });
});

describe('a typed day', () => {
  // 2026-12-30 is a Wednesday, 2027-01-02 a Saturday.
  it.each([
    ['today', '2026-12-30', '2026-12-30'],
    ['yesterday', '2027-01-01', '2026-12-31'],
    ['wednesday', '2026-12-30', '2026-12-30'],
    ['fri', '2026-12-30', '2026-12-25'],
    ['thursday', '2027-01-02', '2026-12-31'],
    ['last wednesday', '2026-12-30', '2026-12-23'],
    ['last friday', '2027-01-02', '2027-01-01'],
    ['nov 1', '2026-12-30', '2026-11-01'],
    ['dec 30', '2027-01-02', '2026-12-30'],
    ['30 dec', '2026-12-30', '2026-12-30'],
    ['jan 5', '2026-12-30', '2026-01-05'],
    ['jan 1', '2027-01-02', '2027-01-01'],
    ['feb 29', '2027-03-01', '2024-02-29'],
    ['nov 1 2025', '2026-12-30', '2025-11-01'],
    ['2026-11-01', '2026-12-30', '2026-11-01'],
  ])('reads %s on %s as %s', (text, today, day) => {
    expect(parsePastDay(text, today)).toBe(day);
  });

  it.each(['tomorrow', 'next friday', 'in 3 days', 'end of week', 'end of month', 'nonsense'])(
    'refuses %s',
    (text) => {
      expect(parsePastDay(text, '2026-12-30')).toBeNull();
    },
  );
});

describe('the list', () => {
  it('appends the next page, and drops an answer for old filters', async () => {
    const answers: ((value: Awaited<ReturnType<AuditApi['list']>>) => void)[] = [];
    const api = {
      list: vi.fn<AuditApi['list']>(() => new Promise((resolve) => answers.push(resolve))),
    };
    const views: AuditView[] = [];
    const log = new AuditLog(api, (view) => views.push(view));
    const page = (id: string, nextCursor: string | null) => ({
      ok: true as const,
      result: { entries: [entry({ id })], nextCursor },
    });

    const stale = log.load({ ip: '10.0.0.1' });
    const current = log.load({});
    answers[1]?.(page('new', 'c1'));
    answers[0]?.(page('old', null));
    await Promise.all([stale, current]);
    expect(views.at(-1)?.entries?.map((e) => e.id)).toEqual(['new']);

    const more = log.more();
    answers[2]?.(page('second', null));
    await more;
    expect(api.list).toHaveBeenLastCalledWith({ cursor: 'c1' });
    expect(views.at(-1)?.entries?.map((e) => e.id)).toEqual(['new', 'second']);
  });
});

describe('a list that took too long', () => {
  it('tells the Admin to narrow the filters, in the server’s words', async () => {
    // What `audit.list` answers when its statement is cancelled (SPEC-071 §6).
    const message =
      'The audit log took too long to read. Filter by date, person or event, then try again.';
    const body = { ok: false, error: { code: 'INVALID_INPUT', message, correlationId: 'c1' } };
    const api = httpAuditApi(
      () => Promise.resolve(new Response(JSON.stringify(body), { status: 400 })),
      () => '',
    );
    const views: AuditView[] = [];
    await new AuditLog(api, (view) => views.push(view)).load({});
    const shown = views.at(-1)?.error ?? '';
    const html = renderToString(
      createElement(AuditProblem, { message: shown, onRetry: () => undefined }),
    );
    expect(html).toContain(message);
  });
});

describe('the rows, read aloud', () => {
  it('name each value by its column', () => {
    const html = renderToString(
      createElement(AuditList, {
        entries: [entry({ ip: '192.0.2.7' })],
        nameOf: () => undefined,
        now: new Date('2026-12-30T12:00:00Z'),
      }),
    );
    for (const column of ['Time', 'Person', 'Event', 'Source', 'IP address']) {
      expect(html).toContain(`${column}: </span>`);
    }
    // Nothing to say, nothing said.
    expect(html).not.toContain('Details: </span>');
  });
});

describe('getting there', () => {
  it('is an Admin section, and in Mod+K for Admins only', () => {
    expect(settingsNav(true)).toContain(SETTINGS.auditLog);
    expect(settingsNav(false)).not.toContain(SETTINGS.auditLog);
    const ctx = (role: 'admin' | 'member') =>
      ({
        navigate: () => undefined,
        actor: userActor({ userId: ID, role, memberships: [] }),
      }) as unknown as CommandContext;
    expect(OPEN_AUDIT_LOG.when?.(ctx('admin'))).toBe(true);
    expect(OPEN_AUDIT_LOG.when?.(ctx('member'))).toBe(false);
  });
});
