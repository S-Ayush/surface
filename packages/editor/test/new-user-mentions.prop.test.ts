// PLAN-041 S1: who a save newly mentions (SPEC-041 §4.4; AC-3, E-9).
import { propertyParameters } from '@surface/config/properties';
import { MENTIONED_MAX, type DocNodeJSON } from '@surface/domain';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { newUserMentions } from '../src/schema/index.js';

const id = (n: number) => `0190f3b2-7c1a-7d4e-9a1b-${String(n).padStart(12, '0')}`;
const docOf = (users: readonly number[]): DocNodeJSON => ({
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: users.map((n) => ({ type: 'mention', attrs: { kind: 'user', id: id(n) } })),
    },
  ],
});

const users = fc.array(fc.integer({ min: 0, max: 80 }), { maxLength: 90 });
const options = propertyParameters({ seed: 20261230, numRuns: 300 });

describe('newUserMentions', () => {
  it('is the distinct people after and not before, in order, at most 50, unknown ones dropped', () => {
    fc.assert(
      fc.property(users, users, (before, after) => {
        const known = (userId: string) => !userId.endsWith('7');
        const expected = [...new Set(after)]
          .filter((n) => !before.includes(n))
          .map(id)
          .filter(known)
          .slice(0, MENTIONED_MAX);
        expect(newUserMentions(docOf(before), docOf(after), known)).toEqual(expected);
      }),
      options,
    );
  });

  it('takes everyone as new where there was no document, and ignores other kinds', () => {
    const doc: DocNodeJSON = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'mention', attrs: { kind: 'issue', id: id(1) } },
            { type: 'mention', attrs: { kind: 'user', id: id(2) } },
          ],
        },
      ],
    };
    expect(newUserMentions(undefined, doc)).toEqual([id(2)]);
  });
});
