/**
 * The `skipped` field of an operation that declares `skips` (SPEC-022 §6.2 item 4). Such an
 * operation lists `skippedSchema` as its `skipped` output field: the executor fills it from
 * `ctx.skips`, so a handler never returns it (`apps/server/src/executor/skipped.ts`).
 */
import { z } from 'zod';

/** At most this many entries; an operation's input arrays hold at most 250 elements anyway. */
export const MAX_SKIPPED = 250;

/** One input element the operation left out: `index` into `skips.inputKey`, `issue` as sent. */
export const skippedEntrySchema = z.object({
  index: z.int().nonnegative(),
  issue: z.string().describe('The issue reference exactly as it was sent'),
  code: z.string(),
  message: z.string(),
  path: z.array(z.union([z.string(), z.int().nonnegative()])).optional(),
});

export const skippedSchema = z.array(skippedEntrySchema).max(MAX_SKIPPED);
export type SkippedEntry = z.infer<typeof skippedEntrySchema>;
