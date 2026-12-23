/**
 * `/mcp` and `/mcp/readonly` (PLAN-061 S2, SPEC-061 §4.2). Both are registered for **every** HTTP
 * method, MCP on or off, so a browser request there never reaches the web app's not-found
 * handling or the CSRF check. The route answers the checks in this order, the first six before
 * the body is read:
 *
 *   1 ready → 503 · 2 `MCP_ENABLED` → 404 · 3 `Origin` → 403 · 4 `POST` → 405 · 5 a key → 401 ·
 *   6 workspace switch → 403 · 7 content type, size, JSON → 415/413/400 · 8–9 the SDK (adapter).
 *
 * Only an API key signs anyone in here: the cookie is never read (`credentialFor` gives these
 * routes `use: 'none'` without a key). Nothing under `mcp/` may import the database, the sync
 * layer or the handlers (`.dependency-cruiser.cjs`): everything it needs comes in through `deps`.
 */
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { METHODS } from 'node:http';
import type { Caller } from '../auth/key-auth.js';
import { isInvalidKey, sendInvalidKey, type InvalidKey } from '../auth/credential.js';
import { errorBody, ROUTE_ERROR_STATUS, sendRouteError } from '../http/errors.js';
import type { Executor } from '../executor/execute.js';
import type { McpMetrics, McpOutcome } from './metrics.js';
import type { Lifecycle } from '../lifecycle.js';
import { answerMcp, type McpAnswer, type McpCall } from './adapter.js';
import { INTERNAL_ERROR, INVALID_REQUEST, PARSE_ERROR, classify, rpcError } from './jsonrpc.js';

/**
 * False until PLAN-061 S6 turns MCP on (SPEC-061: no release before the tools, the guide and the
 * switches exist). While it is false both addresses answer `404`, as when MCP is off. It is a code
 * constant on purpose: no setting or variable can turn it on early. Tests pass `released: true`.
 */
export const MCP_RELEASED = false;

export const MCP_PATH = '/mcp';
export const MCP_READONLY_PATH = '/mcp/readonly';

export interface McpRoutesDeps {
  readonly lifecycle: Lifecycle;
  /** `MCP_ENABLED`. */
  readonly enabled: boolean;
  /** The origin of `SURFACE_URL`: the only `Origin` that is let through (null is refused). */
  readonly allowedOrigin: string;
  readonly version: string;
  /** Test-only: see `MCP_RELEASED`. */
  readonly released?: boolean;
  /** A key's caller, or `INVALID_KEY`, or nobody. Never looks at the cookie for these routes. */
  readonly caller: (request: FastifyRequest) => Promise<Caller | InvalidKey | undefined>;
  /** `Workspace.mcpEnabled`, read from the database on every request (SPEC-061 §4.2). */
  readonly workspaceEnabled: () => Promise<boolean>;
  /**
   * What the tools use: the catalog of what the key may run, and the query limit. Without it no
   * tool is listed (tests of the protocol alone).
   */
  readonly executor?: Pick<Executor, 'operations' | 'takeQuery' | 'execute'>;
  /** `surface_mcp_*` counters, when `/metrics` is on. */
  readonly metrics?: McpMetrics;
  /** Test-only: stands in for the adapter, to see what the route does when it throws. */
  readonly answer?: (call: McpCall) => Promise<McpAnswer>;
}

/** The caller a request was let in as, kept for the handler. */
const callers = new WeakMap<FastifyRequest, Caller>();

const BODY_LIMIT = 1024 * 1024;

/** Fastify's codes for a body that isn't JSON (invalid syntax, or empty). Others keep SPEC-003's shape. */
const JSON_BODY_ERRORS: ReadonlySet<string> = new Set([
  'FST_ERR_CTP_INVALID_JSON_BODY',
  'FST_ERR_CTP_EMPTY_JSON_BODY',
]);

export function registerMcpRoutes(app: FastifyInstance, deps: McpRoutesDeps): void {
  // Every method Node accepts, not only the ones Fastify knows (`PROPFIND`, `MKCOL`, ...).
  const known = new Set(app.supportedMethods);
  const methods = METHODS.filter((method) => method !== 'CONNECT');
  for (const method of methods) {
    if (!known.has(method)) app.addHttpMethod(method, { hasBody: true });
  }

  for (const { path, readOnly } of [
    { path: MCP_PATH, readOnly: false },
    { path: MCP_READONLY_PATH, readOnly: true },
  ]) {
    app.route({
      method: methods,
      url: path,
      bodyLimit: BODY_LIMIT,
      onRequest: async (request, reply) => guard(deps, request, reply),
      preParsing: async (request, reply) => {
        if (!isJson(request.headers['content-type'])) {
          await reply
            .code(415)
            .send(errorBody(request, 'INVALID_REQUEST', 'Send the request as application/json.'));
        }
      },
      errorHandler: (error, request, reply) => {
        void sendMcpError(error, request, reply);
      },
      handler: (request, reply) => handle(deps, readOnly, request, reply),
    });
  }
}

async function refuse(
  reply: FastifyReply,
  request: FastifyRequest,
  status: number,
  code: string,
  message: string,
): Promise<FastifyReply> {
  await reply.code(status).send(errorBody(request, code, message));
  return reply;
}

/** Checks 1 to 6 (SPEC-061 §4.2): `onRequest`, so before any body is read. */
async function guard(
  deps: McpRoutesDeps,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply | undefined> {
  reply.header('cache-control', 'no-store');

  if (!deps.lifecycle.everReady) {
    reply.header('retry-after', '5');
    return refuse(
      reply,
      request,
      ROUTE_ERROR_STATUS.UNAVAILABLE,
      'UNAVAILABLE',
      'Surface is starting. Try again in a few seconds.',
    );
  }
  if (!(deps.released ?? MCP_RELEASED) || !deps.enabled) {
    return refuse(reply, request, 404, 'NOT_FOUND', 'There is nothing at this address.');
  }
  // `Origin` is absent, or exactly this server's origin: `null`, another port, another scheme and a
  // look-alike domain are all refused (DNS rebinding, SPEC-061 §4.2).
  const origin = request.headers.origin;
  if (origin !== undefined && origin !== deps.allowedOrigin) {
    return refuse(reply, request, 403, 'FORBIDDEN', 'This origin can’t use MCP on this server.');
  }
  if (request.method !== 'POST') {
    reply.header('allow', 'POST');
    return refuse(reply, request, 405, 'METHOD_NOT_ALLOWED', 'Use POST for MCP requests.');
  }
  const caller = await deps.caller(request);
  if (caller === undefined || isInvalidKey(caller)) return sendInvalidKey(request, reply);
  if (!(await deps.workspaceEnabled())) {
    return refuse(
      reply,
      request,
      403,
      'FORBIDDEN',
      'MCP is turned off for this workspace. Ask an Admin to turn it on.',
    );
  }
  callers.set(request, caller);
  return undefined;
}

function isJson(header: string | undefined): boolean {
  return header?.split(';')[0]?.trim().toLowerCase() === 'application/json';
}

/** Invalid JSON is `400` with `-32700`; size and type errors keep SPEC-003's shape (check 7). */
function sendMcpError(
  error: FastifyError,
  request: FastifyRequest,
  reply: FastifyReply,
): FastifyReply {
  if (error.statusCode === 400 && JSON_BODY_ERRORS.has(error.code)) {
    return reply
      .code(400)
      .send(
        rpcError(
          null,
          PARSE_ERROR,
          'The request body isn’t valid JSON. Send one JSON-RPC request.',
        ),
      );
  }
  return sendRouteError(error, request, reply);
}

/** The request the SDK sees: no credentials, and a body length that matches what it is given. */
function forwarded(request: FastifyRequest, allowedOrigin: string): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined) continue;
    if (['authorization', 'cookie', 'content-length', 'transfer-encoding'].includes(name)) continue;
    headers.set(name, Array.isArray(value) ? value.join(', ') : value);
  }
  return new Request(new URL(request.routeOptions.url ?? MCP_PATH, allowedOrigin), {
    method: 'POST',
    headers,
    body: JSON.stringify(request.body),
  });
}

async function handle(
  deps: McpRoutesDeps,
  readOnly: boolean,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  // `guard` always ran first; this only keeps the types honest.
  const caller = callers.get(request);
  if (caller === undefined) return sendInvalidKey(request, reply);
  if (request.body === undefined || request.body === null) {
    return reply
      .code(400)
      .send(rpcError(null, INVALID_REQUEST, 'Send one JSON-RPC 2.0 request as the body.'));
  }
  let answer: McpAnswer;
  try {
    answer = await (deps.answer ?? answerMcp)({
      web: forwarded(request, deps.allowedOrigin),
      body: request.body,
      readOnly,
      version: deps.version,
      log: request.log,
      tools:
        deps.executor === undefined
          ? undefined
          : {
              actor: caller.actor,
              executor: deps.executor,
              readOnly,
              correlationId: request.id,
              log: request.log,
              ...(deps.metrics === undefined ? {} : { metrics: deps.metrics }),
            },
    });
  } catch {
    // Whatever the SDK threw may hold text the client sent (a tool name, an id): log a fixed
    // line only, and answer in JSON-RPC (SPEC-061 §4.1, AC-18).
    request.log.error('the MCP adapter failed');
    answer = {
      status: 500,
      body: JSON.stringify(
        rpcError(null, INTERNAL_ERROR, 'Something went wrong. The error has been logged.'),
      ),
    };
  }
  deps.metrics?.request(methodOf(request.body), outcomeOf(answer));
  reply.code(answer.status);
  if (answer.body === undefined) return reply.send();
  return reply.type('application/json').send(answer.body);
}

/** The method of a request body, for the metrics: never anything but a string the SDK may know. */
function methodOf(body: unknown): string | undefined {
  const message = classify(body);
  return message.kind === 'request' || message.kind === 'notification' ? message.method : undefined;
}

/** From what the route is about to send: no tool name, text or id is read, only its shape. */
function outcomeOf(answer: McpAnswer): McpOutcome {
  if (answer.status === 202) return 'accepted';
  if (answer.status >= 500) return 'error';
  if (answer.body === undefined) return answer.status < 400 ? 'ok' : 'rejected';
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer.body);
  } catch {
    return 'error';
  }
  if (typeof parsed !== 'object' || parsed === null) return 'error';
  if (Reflect.has(parsed, 'error'))
    return answer.status >= 400 && answer.status < 500 ? 'rejected' : 'error';
  const result: unknown = Reflect.get(parsed, 'result');
  return typeof result === 'object' && result !== null && Reflect.get(result, 'isError') === true
    ? 'tool_error'
    : 'ok';
}
