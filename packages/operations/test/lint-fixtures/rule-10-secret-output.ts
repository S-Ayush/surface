import { z } from 'zod';
import { defineOperation } from '../../src/index.js';
import { TeamRef } from '../fixtures.js';
import type { LintFixture } from './types.js';

export const fixture: LintFixture = {
  rule: 10,
  operation: defineOperation({
    name: 'team.shareLink',
    kind: 'mutation',
    domain: 'team',
    summary: 'Make a link that joins a team',
    description: 'Returns a link once. Only its hash is stored. Accepts a team key or id.',
    keywords: ['team link', 'join link'],
    input: z.object({ team: TeamRef }),
    output: z.object({ url: z.string() }),
    permission: (p) => p.admin(),
    destructive: false,
    examples: [{ team: 'ENG' }],
    secretOutput: { replayMessage: 'This link was already made. Make a new one.' },
  }),
  message: /has secretOutput, so set sessionOnly: true/,
};
