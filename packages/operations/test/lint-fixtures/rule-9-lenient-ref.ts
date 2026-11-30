import { IssueRef, orAbsent } from '@surface/domain';
import { z } from 'zod';
import { defineOperation } from '../../src/index.js';
import { TeamRef } from '../fixtures.js';
import type { LintFixture } from './types.js';

export const fixture: LintFixture = {
  rule: 9,
  operation: defineOperation({
    name: 'team.placeAfter',
    kind: 'mutation',
    domain: 'team',
    summary: 'Place a team after an issue',
    description: 'Fixture: declares an or-absent reference where LENIENT_REF_OPERATIONS has none.',
    keywords: ['place team', 'lenient ref'],
    input: z.object({ team: TeamRef, after: orAbsent(IssueRef).nullable().optional() }),
    output: z.object({}),
    permission: (p) => p.admin(),
    destructive: false,
    examples: [{ team: 'ENG' }],
  }),
  message:
    /input after is a lenient reference \(orAbsent\), which is not in LENIENT_REF_OPERATIONS/,
};
