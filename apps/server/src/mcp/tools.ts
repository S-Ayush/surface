/**
 * The two MCP tools (SPEC-061 §4.4, §4.5). PLAN-061 S3 adds `search_operations`; S4 adds
 * `execute_operation`.
 *
 * - **Arguments are checked by the handler**, with Zod, before anything else. The SDK gets the
 *   tool's real JSON Schema with a check that accepts everything, because its own check would send
 *   its own text for a bad argument instead of `INVALID_INPUT` (§4.5).
 * - **Every handler catches everything.** Otherwise the SDK sends the text of a thrown error to the
 *   client. An unexpected error is `INTERNAL` with a correlation id, and only a fixed line is logged.
 * - Answers are one text block of compact JSON, with no `outputSchema` or `structuredContent`.
 * - **No tool sends a message before its result**, so answers are always plain JSON (§4.1).
 * - This code does no permission checks of its own: the caller passes what the key may see.
 */
import type { McpServer } from '@modelcontextprotocol/server';
import { OPERATION_DOMAINS } from '@surface/operations';
import { z } from 'zod';
import { registerExecute } from './execute.js';
import { advertise, answer, failure, type ToolContext } from './tool-kit.js';
import { DEFAULT_LIMIT, MAX_LIMIT, MAX_QUERY_LENGTH, searchOperations } from './search.js';

// ---------------------------------------------------------------------------------------------
// search_operations

const DOMAINS = OPERATION_DOMAINS.filter((domain) => domain !== 'debug');

function searchArgs(readOnly: boolean) {
  return z.strictObject({
    query: z
      .string()
      .max(MAX_QUERY_LENGTH)
      .describe('Words to search for, like "assign an issue". Empty lists domains or a domain.'),
    domain: z
      .enum(DOMAINS as [string, ...string[]])
      .optional()
      .describe('Only this domain, like issue. With an empty query, lists its operations.'),
    // On the read-only address there is nothing to filter for but queries.
    kind: (readOnly ? z.enum(['query']) : z.enum(['query', 'mutation']))
      .optional()
      .describe(
        readOnly ? 'Only queries (this address is read-only).' : 'Only queries or only mutations.',
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(MAX_LIMIT)
      .default(DEFAULT_LIMIT)
      .describe(`How many operations to return, 1 to ${MAX_LIMIT}. Default ${DEFAULT_LIMIT}.`),
  });
}

export function searchDescription(readOnly: boolean): string {
  return [
    'Finds Surface operations by plain-language words and returns each one’s name, description, compact input schema and an example. Call it before execute_operation, then run the operation by its exact name.',
    'An empty query lists the domains you can use, or the operations in one domain.',
    readOnly
      ? 'This address is read-only: only operations that read are listed.'
      : 'Only operations your key may run are listed.',
  ].join(' ');
}

function registerSearch(server: McpServer, ctx: ToolContext): void {
  const schema = searchArgs(ctx.readOnly);
  server.registerTool(
    'search_operations',
    {
      title: 'Search operations',
      description: searchDescription(ctx.readOnly),
      inputSchema: advertise(schema),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (raw: unknown) => {
      try {
        // A search counts against the key's query limit; nothing runs when it is used up (E15).
        const taken = ctx.executor.takeQuery(ctx.actor);
        if (!taken.allowed) {
          return failure(
            ctx.correlationId,
            'RATE_LIMITED',
            `Too many requests. Try again in ${taken.retryAfterSeconds} s.`,
            { retryAfter: taken.retryAfterSeconds },
          );
        }
        const parsed = schema.safeParse(raw ?? {});
        if (!parsed.success) {
          const issues = parsed.error.issues.map((issue) => ({
            path: issue.path.filter((p): p is string | number => typeof p !== 'symbol'),
            message: issue.message,
          }));
          return failure(
            ctx.correlationId,
            'INVALID_INPUT',
            'The arguments are not valid. Send { query, domain?, kind?, limit? } as an object.',
            { issues },
          );
        }
        const found = searchOperations(ctx.executor.operations(ctx.actor), {
          query: parsed.data.query,
          domain: parsed.data.domain,
          kind: parsed.data.kind,
          limit: parsed.data.limit,
        });
        // Entries cut to fit are counted: they show whether the default size is too low (§10).
        if ('omitted' in found && found.omitted !== undefined) ctx.metrics?.tooLarge('search');
        return answer(found);
      } catch {
        // Whatever was thrown may hold text the client sent: log a fixed line only.
        ctx.log.error('search_operations failed');
        return failure(
          ctx.correlationId,
          'INTERNAL',
          'Something went wrong. The error has been logged.',
        );
      }
    },
  );
}

export function registerTools(server: McpServer, ctx: ToolContext): void {
  registerSearch(server, ctx);
  registerExecute(server, ctx);
}
