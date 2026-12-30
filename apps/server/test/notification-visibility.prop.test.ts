// SPEC-040 AC-7 (§4.3 rule 2; PLAN-040 S3): whoever subscribed, only active users who can see the
// issue when the fan-out runs get a row.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { runFanOut, userId } from './support/fan-out-db.js';

const person = fc.record({
  active: fc.boolean(),
  member: fc.boolean(),
  subscribed: fc.boolean(),
});

describe('who the fan-out writes for', () => {
  it('writes only for active subscribers who can see the issue', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.boolean(),
        fc.array(person, { minLength: 1, maxLength: 8 }),
        async (privateTeam, people) => {
          const ids = people.map((_, n) => userId(n + 1));
          const pick = (key: keyof (typeof people)[number]) =>
            ids.filter((_, n) => people[n]?.[key] === true);
          const creatorId = userId(99); // the actor, never a recipient
          const { written } = await runFanOut({
            privateTeam,
            creatorId,
            active: pick('active'),
            members: pick('member'),
            subscribers: pick('subscribed'),
          });

          const expected = ids.filter(
            (_, n) =>
              people[n]!.active && people[n]!.subscribed && (!privateTeam || people[n]!.member),
          );
          expect(written.map((row) => row.userId)).toEqual(expected);
        },
      ),
      propertyParameters({ numRuns: 200, seed: 40_07 }),
    );
  });
});
