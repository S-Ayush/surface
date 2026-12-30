/**
 * What both MCP tools share (SPEC-061 §4.5): the request context, the one-text-block answer, the
 * error shape, and how the SDK is given a tool's real JSON Schema.
 */
import type { StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import type { Actor } from '@surface/domain';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { Executor } from '../executor/execute.js';
import type { McpMetrics } from './metrics.js';

/** What a tool needs from the request, built by the route after the key has been accepted. */
export interface ToolContext {
  readonly actor: Actor;
  readonly executor: Pick<Executor, 'operations' | 'takeQuery' | 'execute'>;
  /** True on `/mcp/readonly`. */
  readonly readOnly: boolean;
  readonly correlationId: string;
  /** The client's address, for the audit log. */
  readonly ip?: string;
  readonly log: Pick<Logger, 'error'>;
  /** Counts what was too large; absent where nothing is scraped. */
  readonly metrics?: McpMetrics;
}

export type ToolResult = { content: { type: 'text'; text: string }[]; isError?: true };

export function answer(body: unknown, isError = false): ToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(body) }],
    ...(isError ? { isError: true as const } : {}),
  };
}

export function failure(
  correlationId: string,
  code: string,
  message: string,
  extra: Record<string, unknown> = {},
): ToolResult {
  return answer({ ok: false, error: { code, message, ...extra, correlationId } }, true);
}

/**
 * The SDK's schema slot, filled with the tool's real JSON Schema and a check that accepts every
 * value, so the handler's own Zod check is the only one that answers.
 */
export function advertise(schema: z.ZodType): StandardSchemaWithJSON {
  const json = () => z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'input' });
  return {
    '~standard': {
      version: 1,
      vendor: 'surface',
      validate: (value: unknown) => ({ value }),
      jsonSchema: { input: json, output: json },
    },
  };
}
