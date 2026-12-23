/**
 * Passes one parsed JSON-RPC request to the SDK and returns its JSON answer (SPEC-061 §4.1).
 *
 * The route decides what reaches the SDK: batches, notifications, responses and methods that
 * aren't listed are answered here, so the SDK never runs a batch, never opens a stream
 * (`subscriptions/listen`) and never sees a cancel. Both protocol generations are served from one
 * endpoint with no session:
 *
 * - **2026-07-28** requests go to `createMcpHandler` with `legacy: 'reject'`.
 * - **Older** requests (as `isLegacyRequest` decides) get their own server and a stateless
 *   `WebStandardStreamableHTTPServerTransport` in JSON mode, both closed afterwards.
 *
 * The SDK has no logger and its `onerror` can carry text from the client, so that text is never
 * logged: only a fixed line is. Nothing here uses `console`. No abort signal is passed on: a client
 * that disconnects doesn't cancel a mutation that has started (§4.2).
 */
import {
  createMcpHandler,
  isLegacyRequest,
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/server';
import type { Logger } from 'pino';
import {
  INTERNAL_ERROR,
  INVALID_REQUEST,
  METHOD_NOT_FOUND,
  classify,
  rpcError,
  type JsonRpcId,
} from './jsonrpc.js';
import { createSurfaceServer } from './server.js';
import type { ToolContext } from './tool-kit.js';

/** What 2026-07-28 serves (SPEC-061 §4.1). Anything else is `404` with `-32601`. */
export const MODERN_METHODS: ReadonlySet<string> = new Set([
  'server/discover',
  'tools/list',
  'tools/call',
]);

/** What older revisions serve. Anything else is `200` with `-32601`, as the SDK answers it. */
export const LEGACY_METHODS: ReadonlySet<string> = new Set([
  'initialize',
  'ping',
  'tools/list',
  'tools/call',
]);

export interface McpAnswer {
  readonly status: number;
  /** Absent for `202`. */
  readonly body?: string;
}

export interface McpCall {
  /** The request as the client sent it, without its credentials. */
  readonly web: Request;
  readonly body: unknown;
  readonly readOnly: boolean;
  readonly version: string;
  readonly log: Pick<Logger, 'warn' | 'error'>;
  /** What the tools run with; absent in tests that only exercise the protocol. */
  readonly tools?: ToolContext | undefined;
}

const json = (status: number, value: unknown): McpAnswer => ({
  status,
  body: JSON.stringify(value),
});

export async function answerMcp(call: McpCall): Promise<McpAnswer> {
  const message = classify(call.body);
  switch (message.kind) {
    case 'batch':
      return json(
        400,
        rpcError(null, INVALID_REQUEST, 'Batches aren’t supported. Send one request.'),
      );
    case 'invalid':
      return json(400, rpcError(null, INVALID_REQUEST, 'Send one JSON-RPC 2.0 request.'));
    case 'response':
    case 'notification':
      return { status: 202 };
    case 'request':
      break;
  }

  const legacy = await isLegacyRequest(call.web.clone(), call.body);
  const allowed = legacy ? LEGACY_METHODS : MODERN_METHODS;
  if (!allowed.has(message.method)) return unknownMethod(message.id, legacy);

  const answer = legacy ? await viaTransport(call) : await viaHandler(call);
  return answer;
}

function unknownMethod(id: JsonRpcId, legacy: boolean): McpAnswer {
  // A body that tells it apart from the `404 NOT_FOUND` of "MCP is off" (SPEC-061 §4.1).
  return json(legacy ? 200 : 404, rpcError(id, METHOD_NOT_FOUND, 'Method not found'));
}

async function viaHandler(call: McpCall): Promise<McpAnswer> {
  const handler = createMcpHandler(
    () =>
      createSurfaceServer({ version: call.version, readOnly: call.readOnly, tools: call.tools }),
    { legacy: 'reject', onerror: () => call.log.warn('the MCP protocol layer refused a request') },
  );
  try {
    return await fromResponse(await handler.fetch(call.web, { parsedBody: call.body }), call);
  } finally {
    await handler.close();
  }
}

async function viaTransport(call: McpCall): Promise<McpAnswer> {
  const server = createSurfaceServer({
    version: call.version,
    readOnly: call.readOnly,
    tools: call.tools,
  });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  const report = () => call.log.warn('the MCP protocol layer refused a request');
  server.server.onerror = report;
  transport.onerror = report;
  try {
    await server.connect(transport);
    return await fromResponse(
      await transport.handleRequest(call.web, { parsedBody: call.body }),
      call,
    );
  } finally {
    await transport.close();
    await server.close();
  }
}

/** Answers are always JSON. A stream here is a bug: close it and say nothing about it (§4.2). */
async function fromResponse(response: Response, call: McpCall): Promise<McpAnswer> {
  if (response.headers.get('content-type')?.includes('text/event-stream') === true) {
    await response.body?.cancel();
    call.log.error('the MCP protocol layer answered with a stream');
    return json(
      500,
      rpcError(null, INTERNAL_ERROR, 'Something went wrong. The error has been logged.'),
    );
  }
  const text = await response.text();
  return text === '' ? { status: response.status } : { status: response.status, body: text };
}
