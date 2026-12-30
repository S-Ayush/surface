/**
 * `execute_operation` (PLAN-061 S4, SPEC-061 §4.5, §4.6): runs one operation through
 * `executor.execute` with the actor kind `mcp`, then makes the answer fit its size limit.
 *
 * This code does no permission checks, reference lookups or writes of its own, and doesn't use
 * the sync queue: whatever the executor answers is what the client gets, as SPEC-003 words it
 * (`UNKNOWN_OPERATION` with its suggestions, `FORBIDDEN`, `NOT_FOUND`, `RATE_LIMITED`, ...).
 * The read-only address is not decided here: the actor carries the mark, and the executor refuses
 * every mutation for it at step 3.
 */
import type { McpServer } from '@modelcontextprotocol/server';
import { MAX_FIELD_LENGTH, MAX_FIELDS } from '@surface/operations';
import { z } from 'zod';
import { answer, advertise, failure, type ToolContext, type ToolResult } from './tool-kit.js';
import { DEFAULT_MAX_KB, MAX_MAX_KB, MIN_MAX_KB, fitAnswer } from './size.js';

const MAX_OPERATION_LENGTH = 200;
const MAX_CLIENT_MUTATION_ID = 200;

function executeArgs(readOnly: boolean) {
  const shape = {
    operation: z
      .string()
      .min(1)
      .max(MAX_OPERATION_LENGTH)
      .describe('The exact operation name from search_operations, like issue.update.'),
    input: z
      .record(z.string(), z.unknown(), {
        error: 'Send input as an object, like {"issue": "ENG-42"}, not as text that contains JSON.',
      })
      .default({})
      .describe('The operation’s input, an object. Use references like ENG-42 or me.'),
    fields: z
      .array(z.string().min(1).max(MAX_FIELD_LENGTH))
      .max(MAX_FIELDS)
      .optional()
      .describe(`Only these output paths, like ["title", "status.name"]. Up to ${MAX_FIELDS}.`),
    maxKb: z
      .number()
      .int()
      .min(MIN_MAX_KB)
      .max(MAX_MAX_KB)
      .default(DEFAULT_MAX_KB)
      .describe(
        `The largest answer to return, ${MIN_MAX_KB} to ${MAX_MAX_KB} KB. Default ${DEFAULT_MAX_KB}.`,
      ),
  };
  return readOnly
    ? z.strictObject(shape)
    : z.strictObject({
        ...shape,
        clientMutationId: z
          .string()
          .min(1)
          .max(MAX_CLIENT_MUTATION_ID)
          .optional()
          .describe(
            'For a change: a new UUID for each change. Reuse it only to retry exactly the same call.',
          ),
      });
}

export function executeDescription(readOnly: boolean): string {
  return readOnly
    ? 'Runs one Surface operation that reads, by its exact name, with input as an object. Find the name and input with search_operations first. This address is read-only: nothing can be changed here. Send fields to get only part of the output, and maxKb to allow a larger answer.'
    : 'Runs one Surface operation by its exact name, with input as an object. Find the name and input with search_operations first. For a change, send a new UUID as clientMutationId for each change, and reuse it only to retry exactly the same call. Send fields to get only part of the output, and maxKb to allow a larger answer. A saved change is never reported as an error. A bulk change lists the items it skipped in skipped; if that list is cut to fit, skippedTotal and skippedOmitted say how many were left out.';
}

/** Annotations: fixed for every key, so none can be wrong for a key with fewer permissions (§4.5). */
export function executeAnnotations(readOnly: boolean) {
  return readOnly
    ? ({ readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const)
    : ({
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      } as const);
}

/** The `maxKb` a client asked for when it is valid, else the default: the limit for an error about the arguments. */
function limitAsked(raw: unknown): number {
  const asked: unknown =
    typeof raw === 'object' && raw !== null ? Reflect.get(raw, 'maxKb') : undefined;
  return typeof asked === 'number' &&
    Number.isInteger(asked) &&
    asked >= MIN_MAX_KB &&
    asked <= MAX_MAX_KB
    ? asked
    : DEFAULT_MAX_KB;
}

/** A change that was saved whose answer could not be sized: still a success, never an error. */
const SAVED_BUT_NOT_SHOWN = {
  ok: true,
  resultOmitted: {
    reason: 'too_large',
    hint: 'The change was saved. Don’t run it again. Use a query to read the result.',
  },
};

/** One call, as the tool answers it. Exported so tests can run it without the protocol. */
export async function runExecute(ctx: ToolContext, raw: unknown): Promise<ToolResult> {
  let saved: boolean | undefined;
  try {
    const parsed = executeArgs(ctx.readOnly).safeParse(raw ?? {});
    if (!parsed.success) {
      const issues = parsed.error.issues.map((issue) => ({
        path: issue.path.filter((p): p is string | number => typeof p !== 'symbol'),
        message: issue.message,
      }));
      // Up to 50 `fields` can each name an issue, so even this error is made to fit.
      const sized = fitAnswer(
        {
          ok: false,
          error: {
            code: 'INVALID_INPUT',
            message:
              'The arguments are not valid. Send { operation, input?, fields?, maxKb?' +
              (ctx.readOnly ? '' : ', clientMutationId?') +
              ' } as an object.',
            issues,
            correlationId: ctx.correlationId,
          },
        },
        {
          maxKb: limitAsked(raw),
          kind: undefined,
          operation: '',
          correlationId: ctx.correlationId,
        },
      );
      if (sized.tooLarge !== undefined) ctx.metrics?.tooLarge(sized.tooLarge);
      return answer(sized.body, true);
    }
    const args = parsed.data;
    // Looked up before the call: once the executor has answered, a change may be saved, and
    // nothing after that may turn it into an error.
    const kind = ctx.executor.operations(ctx.actor).find((op) => op.name === args.operation)?.kind;
    // Absent from the read-only schema, so it can only be here on `/mcp`.
    const given: unknown = Reflect.get(args, 'clientMutationId');
    const clientMutationId = typeof given === 'string' ? given : undefined;
    const executed = await ctx.executor.execute(args.operation, args.input, ctx.actor, {
      correlationId: ctx.correlationId,
      ...(ctx.ip === undefined ? {} : { ip: ctx.ip }),
      ...(args.fields === undefined ? {} : { fields: args.fields }),
      ...(clientMutationId === undefined ? {} : { clientMutationId }),
    });
    saved = executed.ok && kind !== 'query';
    const sized = fitAnswer(executed, {
      maxKb: args.maxKb,
      kind,
      operation: args.operation,
      correlationId: ctx.correlationId,
    });
    if (sized.tooLarge !== undefined) ctx.metrics?.tooLarge(sized.tooLarge);
    return answer(sized.body, sized.isError);
  } catch {
    // Whatever was thrown may hold text the client sent: log a fixed line only (AC-18).
    ctx.log.error('execute_operation failed');
    // The executor answered and a change may be saved: say so, never `INTERNAL` (§4.6).
    if (saved === true) return answer(SAVED_BUT_NOT_SHOWN);
    return failure(
      ctx.correlationId,
      'INTERNAL',
      'Something went wrong. The error has been logged.',
    );
  }
}

export function registerExecute(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'execute_operation',
    {
      title: 'Execute operation',
      description: executeDescription(ctx.readOnly),
      inputSchema: advertise(executeArgs(ctx.readOnly)),
      annotations: executeAnnotations(ctx.readOnly),
    },
    (raw: unknown) => runExecute(ctx, raw),
  );
}
