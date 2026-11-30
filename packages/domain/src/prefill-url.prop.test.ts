// SPEC-023 AC-21: reading back a link made by `prefillUrl` gives the same issue; over 8,000
// characters the description is left out. The workspace is adversarial on purpose: names that
// repeat, differ only by case, hold commas, line separators or control characters, and a
// deactivated user. The expected result is always the issue itself, never what the code returns.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { normalizeTitle } from './issue.js';
import {
  PREFILL_URL_MAX_LENGTH,
  parsePrefillParams,
  prefillUrl,
  type PrefillIssue,
  type PrefillStore,
} from './prefill.js';
import { ME, WITH_PRIVATE } from './prefill-fixtures.js';

const LS = String.fromCharCode(0x2028);
const CTRL = String.fromCharCode(1);

/** WITH_PRIVATE plus the names a link has the most trouble with. */
const TRICKY: PrefillStore = {
  ...WITH_PRIVATE,
  statuses: [
    ...WITH_PRIVATE.statuses,
    { id: 's-dup-1', teamId: 't-eng', name: 'Review', category: 'started' },
    { id: 's-dup-2', teamId: 't-eng', name: 'Review', category: 'started' },
    { id: 's-case-1', teamId: 't-eng', name: 'Ready', category: 'unstarted' },
    { id: 's-case-2', teamId: 't-eng', name: 'ready', category: 'unstarted' },
    { id: 's-comma', teamId: 't-eng', name: 'Done, mostly', category: 'completed' },
  ],
  labels: [
    ...WITH_PRIVATE.labels,
    { id: 'l-dup-1', teamId: 't-eng', name: 'dup', archived: false, isGroup: false },
    { id: 'l-dup-2', teamId: 't-eng', name: 'dup', archived: false, isGroup: false },
    { id: 'l-case-1', teamId: 't-eng', name: 'Case', archived: false, isGroup: false },
    { id: 'l-case-2', teamId: 't-eng', name: 'case', archived: false, isGroup: false },
    { id: 'l-comma', teamId: 't-eng', name: 'a,b', archived: false, isGroup: false },
    { id: 'l-ls', teamId: 't-eng', name: `Line${LS}Sep`, archived: false, isGroup: false },
    { id: 'l-ctl', teamId: 't-eng', name: `ctl${CTRL}x`, archived: false, isGroup: false },
    { id: 'l-shadow', teamId: 't-eng', name: 'Customer', archived: false, isGroup: false },
    { id: 'l-pad', teamId: 't-eng', name: ' padded ', archived: false, isGroup: false },
  ],
  users: [
    ...WITH_PRIVATE.users,
    { id: 'u-ada2', name: 'bob', displayName: 'Ada', active: true },
    { id: 'u-same-1', name: 'Twin', displayName: 'twin', active: true },
    { id: 'u-same-2', name: 'Twin', displayName: 'twin', active: true },
    { id: 'u-comma', name: 'Smith, Jo', displayName: 'jo&co=1', active: true },
  ],
};

const ENG_STATUSES = TRICKY.statuses.filter((s) => s.teamId === 't-eng' && s.category !== 'triage');
const ENG_LABELS = TRICKY.labels
  .filter((l) => (l.teamId === 't-eng' || l.teamId === null) && !l.archived && !l.isGroup)
  .map((l) => l.id);
const ENG_USERS = TRICKY.users.filter((u) => u.active).map((u) => u.id);

const lonePair = (s: string) => s.replace(/\p{Cs}/gu, '');
const text = fc.string({ unit: 'binary', minLength: 1, maxLength: 60 }).map(lonePair);
// A stored title is already one line (SPEC-011 §4.1); NUL never reaches Postgres either.
const title = text
  .map((t) => normalizeTitle(t.replaceAll('\0', '')))
  .filter((t) => t !== '' && [...t].length <= 255);
const description = fc.option(
  text.map((t) => t.replaceAll('\0', '')),
  { nil: null },
);

const issue = fc.record({
  teamId: fc.constant('t-eng'),
  title,
  description,
  statusId: fc.constantFrom(null, ...ENG_STATUSES.map((s) => s.id)),
  priority: fc.constantFrom(0, 1, 2, 3, 4),
  assigneeId: fc.constantFrom(null, ...ENG_USERS),
  estimate: fc.constantFrom(null, 1, 2, 3, 4, 5),
  labelIds: fc.subarray(ENG_LABELS, { maxLength: 8 }),
});

const secIssue = fc.record({
  teamId: fc.constant('t-sec'),
  title,
  description,
  statusId: fc.constantFrom(null, 's-sec-x'),
  priority: fc.constantFrom(0, 1, 2, 3, 4),
  assigneeId: fc.constantFrom(null, ME, 'u-bob'),
  estimate: fc.constantFrom(null, 1, 3),
  labelIds: fc.subarray(['l-sec', 'l-ws']),
});

const searchOf = (link: string) => {
  const match = /^https?:\/\/[^/]+\/team\/([A-Z]+)\/new(\?.*)?$/.exec(link);
  return { search: match?.[2] ?? '', key: match?.[1] };
};

const base: PrefillIssue = {
  teamId: 't-eng',
  title: 'Long one',
  description: null,
  statusId: null,
  priority: 2,
  assigneeId: null,
  estimate: null,
  labelIds: [],
};

describe('prefillUrl and parsePrefillParams (properties)', () => {
  it('reads back the same team, title, description, status, priority, assignee, estimate and labels', () => {
    fc.assert(
      fc.property(fc.oneof(issue, secIssue), (made) => {
        const link = prefillUrl(made, TRICKY, 'https://surface.test');
        expect(link?.url.startsWith('https://surface.test/team/')).toBe(true);
        const { search, key } = searchOf(link?.url ?? '');
        const back = parsePrefillParams(search, TRICKY, key);
        expect(back.dropped).toEqual([]);
        expect(back).toMatchObject({
          teamId: made.teamId,
          title: made.title,
          statusId: made.statusId,
          priority: made.priority,
          assigneeId: made.assigneeId,
          estimate: made.estimate,
        });
        // A description of only spaces is no description, as in the composer.
        const wantsDescription =
          link?.descriptionOmitted === false && made.description?.trim() !== ''
            ? made.description
            : null;
        expect(back.description).toBe(wantsDescription ?? null);
        expect([...back.labelIds].sort()).toEqual([...made.labelIds].sort());
      }),
      propertyParameters({ seed: 23026, numRuns: 500 }),
    );
  });

  it('leaves out a deactivated assignee instead of naming them', () => {
    fc.assert(
      fc.property(title, (t) => {
        const link = prefillUrl(
          { ...base, title: t, assigneeId: 'u-gone' },
          TRICKY,
          'https://x.test',
        );
        const { search, key } = searchOf(link?.url ?? '');
        expect(search).not.toContain('assignee');
        expect(parsePrefillParams(search, TRICKY, key).dropped).toEqual([]);
      }),
      propertyParameters({ seed: 23030, numRuns: 100 }),
    );
  });

  it('leaves the description out over 8,000 characters and says so', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: PREFILL_URL_MAX_LENGTH, max: PREFILL_URL_MAX_LENGTH + 3000 }),
        (n) => {
          const link = prefillUrl(
            { ...base, description: 'word '.repeat(Math.ceil(n / 5)) },
            TRICKY,
            'https://x.test',
          );
          expect(link?.descriptionOmitted).toBe(true);
          expect(link?.url.length).toBeLessThanOrEqual(PREFILL_URL_MAX_LENGTH);
          const { search, key } = searchOf(link?.url ?? '');
          expect(parsePrefillParams(search, TRICKY, key)).toMatchObject({
            title: 'Long one',
            description: null,
            priority: 2,
          });
        },
      ),
      propertyParameters({ seed: 23028, numRuns: 50 }),
    );
  });

  it('reads any query string without throwing, with a title within the limit', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 300 }), (search) => {
        const r = parsePrefillParams(search, TRICKY);
        expect([...r.title].length).toBeLessThanOrEqual(255);
        expect(r.labelIds.length).toBeLessThanOrEqual(20);
      }),
      propertyParameters({ seed: 23029, numRuns: 300 }),
    );
  });

  it('makes no link for a team the store does not hold', () => {
    expect(prefillUrl({ ...base, teamId: 'gone' }, TRICKY, 'https://x.test')).toBeUndefined();
  });
});
