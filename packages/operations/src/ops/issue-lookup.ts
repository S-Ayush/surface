/**
 * `issue.lookup` (SPEC-040 §6, AC-16; PLAN-040 S4): summaries for ids a client holds but its
 * replica doesn't, like the Subscribed tab's. It takes plain ids, not references, on purpose: an
 * id that names nothing the caller may see is left out, never reported.
 */
import { z } from 'zod';
import { defineOperation } from '../define.js';
import { IssueSummarySchema } from './issue.js';

/** At most this many ids in one call. */
export const ISSUE_LOOKUP_LIMIT = 100;

export const issueLookup = defineOperation({
  name: 'issue.lookup',
  kind: 'query',
  domain: 'issue',
  summary: 'Look up issues by their ids',
  description:
    'Returns a summary for each id that names an issue you can see and that isn’t deleted, in the order asked, archived ones included. Every other id is left out, with nothing to say why.',
  keywords: ['lookup issues', 'issues by id', 'fetch issues'],
  input: z.object({
    issues: z
      .array(z.uuid('Use issue ids'))
      .min(1, 'Give at least one issue id.')
      .max(ISSUE_LOOKUP_LIMIT, `Look up to ${ISSUE_LOOKUP_LIMIT} issues at a time.`),
  }),
  output: z.object({ issues: z.array(IssueSummarySchema) }),
  permission: (p) => p.any(),
  destructive: false,
  examples: [{ issues: ['0192f0c1-7e5a-7b3c-9d4e-0000000000e1'] }],
});
