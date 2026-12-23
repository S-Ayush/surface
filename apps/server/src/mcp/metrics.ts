/**
 * MCP metrics (SPEC-061 §10). Labels take fixed values only: no tool name, operation name, key,
 * person or client text ever becomes a label (AC-25), so the number of series is small and fixed.
 */
import { Counter, type Registry } from 'prom-client';

/** The methods the server knows; any other becomes `other`. */
export const METRIC_METHODS = [
  'server/discover',
  'initialize',
  'ping',
  'tools/list',
  'tools/call',
] as const;

/**
 * How a request ended: `ok`, a tool's own error (`tool_error`), a protocol error answered in
 * JSON-RPC (`error`), a message that needs no answer (`accepted`), or a request the route turned
 * away (`rejected`, 4xx).
 */
export const METRIC_OUTCOMES = ['ok', 'tool_error', 'error', 'accepted', 'rejected'] as const;
export type McpOutcome = (typeof METRIC_OUTCOMES)[number];

/** What was too large: a query, a saved change, an error, or a search answer (cut to fit). */
export const TOO_LARGE_KINDS = ['query', 'mutation', 'error', 'search'] as const;
export type McpTooLargeKind = (typeof TOO_LARGE_KINDS)[number];

export interface McpMetrics {
  /** `method` is any text: it is mapped to a fixed label here. */
  request(method: string | undefined, outcome: McpOutcome): void;
  tooLarge(kind: McpTooLargeKind): void;
}

export const noMcpMetrics: McpMetrics = { request: () => undefined, tooLarge: () => undefined };

export function mcpMetrics(registry: Registry): McpMetrics {
  const requests = new Counter({
    name: 'surface_mcp_requests_total',
    help: 'MCP requests by method (fixed set, other for the rest) and outcome',
    labelNames: ['method', 'outcome'] as const,
    registers: [registry],
  });
  const tooLarge = new Counter({
    name: 'surface_mcp_response_too_large_total',
    help: 'MCP answers that did not fit the size limit, by what was too large',
    labelNames: ['kind'] as const,
    registers: [registry],
  });
  // Every series shows 0 from the start, so a scrape never lacks one.
  for (const method of [...METRIC_METHODS, 'other']) {
    for (const outcome of METRIC_OUTCOMES) requests.inc({ method, outcome }, 0);
  }
  for (const kind of TOO_LARGE_KINDS) tooLarge.inc({ kind }, 0);
  const known: ReadonlySet<string> = new Set(METRIC_METHODS);
  return {
    request: (method, outcome) =>
      requests.inc({
        method: method !== undefined && known.has(method) ? method : 'other',
        outcome,
      }),
    tooLarge: (kind) => tooLarge.inc({ kind }),
  };
}
