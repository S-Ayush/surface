// SPEC-023 AC-21: reading back a link made by `prefillUrl` gives the same issue; over 8,000
// characters the description is left out.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  PREFILL_URL_MAX_LENGTH,
  parsePrefillParams,
  prefillUrl,
  type PrefillIssue,
} from './prefill.js';
import { ME, WITH_PRIVATE } from './prefill-fixtures.js';

const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
const text = fc.string({ unit: 'binary', minLength: 1, maxLength: 60 });
const title = text
  .map((t) =>
    clean(t)
      .replace(/[\p{Zl}\p{Zp}\p{Cc}]/gu, ' ')
      .trim(),
  )
  .filter((t) => t !== '');

const issue = (teamId: 't-eng' | 't-sec') =>
  fc.record({
    teamId: fc.constant(teamId),
    title,
    description: fc.option(text.map(clean), { nil: null }),
    statusId: fc.constantFrom(
      ...(teamId === 't-eng' ? ['s-todo', 's-prog', null] : ['s-sec-x', null]),
    ),
    priority: fc.constantFrom(0, 1, 2, 3, 4),
    assigneeId: fc.constantFrom(ME, 'u-bob', null),
    estimate: fc.constantFrom(null, 1, 2, 3, 4, 5),
    labelIds: fc.subarray(teamId === 't-eng' ? ['l-bug', 'l-ws'] : ['l-sec', 'l-ws']),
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
      fc.property(fc.oneof(issue('t-eng'), issue('t-sec')), (made) => {
        const link = prefillUrl(made, WITH_PRIVATE, 'https://surface.test');
        expect(link?.url.startsWith('https://surface.test/team/')).toBe(true);
        expect(link?.descriptionOmitted).toBe(false);
        const { search, key } = searchOf(link?.url ?? '');
        const back = parsePrefillParams(search, WITH_PRIVATE, key);
        expect(back.dropped).toEqual([]);
        expect(back).toMatchObject({
          teamId: made.teamId,
          title: made.title,
          description:
            made.description === null || made.description.trim() === '' ? null : made.description,
          statusId: made.statusId,
          priority: made.priority,
          assigneeId: made.assigneeId,
          estimate: made.estimate,
        });
        expect([...back.labelIds].sort()).toEqual([...made.labelIds].sort());
      }),
      propertyParameters({ seed: 23026, numRuns: 300 }),
    );
  });

  it('leaves the description out over 8,000 characters and says so', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: PREFILL_URL_MAX_LENGTH, max: PREFILL_URL_MAX_LENGTH + 3000 }),
        (n) => {
          const link = prefillUrl(
            { ...base, description: 'word '.repeat(Math.ceil(n / 5)) },
            WITH_PRIVATE,
            'https://x.test',
          );
          expect(link?.descriptionOmitted).toBe(true);
          expect(link?.url.length).toBeLessThanOrEqual(PREFILL_URL_MAX_LENGTH);
          const { search, key } = searchOf(link?.url ?? '');
          expect(parsePrefillParams(search, WITH_PRIVATE, key)).toMatchObject({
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
        const r = parsePrefillParams(search, WITH_PRIVATE);
        expect([...r.title].length).toBeLessThanOrEqual(255);
      }),
      propertyParameters({ seed: 23029, numRuns: 300 }),
    );
  });

  it('makes no link for a team the store does not hold', () => {
    expect(prefillUrl({ ...base, teamId: 'gone' }, WITH_PRIVATE, 'https://x.test')).toBeUndefined();
  });
});
