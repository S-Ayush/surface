// SPEC-040 AC-7 (§4.3 rule 2; PLAN-040 S3): whoever subscribed, only active users who can see the
// issue when the fan-out runs get a row.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ISSUE, runFanOut, userId } from './support/fan-out-db.js';

const person = fc.record({
  active: fc.boolean(),
  member: fc.boolean(),
  subscribed: fc.boolean(),
});

describe('who the fan-out writes for', () => {
  const kinds = ['comment', 'mention', 'assignment', 'status'] as const;

  it('writes only for people the event is about who can see the issue', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...kinds),
        fc.boolean(),
        fc.array(person, { minLength: 1, maxLength: 8 }),
        async (kind, privateTeam, people) => {
          const ids = people.map((_, n) => userId(n + 1));
          const pick = (key: keyof (typeof people)[number]) =>
            ids.filter((_, n) => people[n]?.[key] === true);
          const creatorId = userId(99); // the actor, never a recipient
          // A mention and an assignment name people whether they subscribe or not.
          const named = kind === 'mention' ? ids : kind === 'assignment' ? ids.slice(0, 1) : [];
          const issue = { type: 'issue', id: ISSUE };
          const event = {
            comment: {},
            mention: { data: { issueId: ISSUE, mentioned: named } },
            assignment: {
              type: 'issue.updated',
              subject: issue,
              data: {},
              changes: { assigneeId: { from: null, to: named[0] } },
            },
            status: {
              type: 'issue.updated',
              subject: issue,
              data: {},
              changes: { statusId: { from: userId(701), to: userId(702) } },
            },
          }[kind];
          const { written } = await runFanOut({
            privateTeam,
            creatorId,
            active: pick('active'),
            members: pick('member'),
            subscribers: kind === 'assignment' ? [] : pick('subscribed'),
            statuses: [
              { id: userId(701), category: 'started' },
              { id: userId(702), category: 'completed' },
            ],
            event,
          });

          const about = new Set([...named, ...(kind === 'assignment' ? [] : pick('subscribed'))]);
          const expected = ids.filter(
            (id, n) => about.has(id) && people[n]!.active && (!privateTeam || people[n]!.member),
          );
          expect(written.map((row) => row.userId)).toEqual(expected);
        },
      ),
      propertyParameters({ numRuns: 200, seed: 40_07 }),
    );
  });
});
