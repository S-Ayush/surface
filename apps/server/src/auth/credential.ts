/**
 * Which credential a request uses: an API key or the session cookie (SPEC-060 §4.3, ADR-0032).
 *
 * **One function decides, and the CSRF hook and the actor resolver both call it**, so the two
 * can't disagree about whether the cookie counts. It reads the route Fastify matched
 * (`request.routeOptions.url`) and the method, never the raw URL, so a differently written path
 * can't skip the CSRF check of another route. Nothing here looks anything up.
 *
 * - On a route in `KEY_ROUTES`, a header with the scheme `Bearer` (any case) and a token that
 *   starts with `sfc_` is a key, and **the cookie is then ignored completely**, even if the key
 *   turns out to be invalid.
 * - Any other `Authorization` header is treated as absent, on every route (a proxy may add
 *   `Basic` or its own `Bearer` to every browser request). So is an `sfc_` header on any other
 *   route, or on a path that matches no route.
 * - `/mcp` and `/mcp/readonly` (PLAN-061 S2, SPEC-061 §4.2) take a key on **every** method and
 *   **never** the cookie: a request there without a valid-looking key has no credential at all
 *   (`use: 'none'`), whatever else it sends, so no session is read and no CSRF token is asked for.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import { errorBody } from '../http/errors.js';
import { API_KEY_TOKEN_PREFIX } from './api-keys.js';

/** What a route that accepts a key does with one. */
export type KeyArea =
  /** `POST /api/ops/:name`, `GET /api/ops`: the operations API. */
  | 'ops'
  /** `GET` and `HEAD /files/:id`: downloads, for a key that can read. */
  | 'download'
  /** `POST /files/upload`: for a key with Write or full access that covers every team. */
  | 'upload'
  /** `/sync/*`: a valid key gets `403` (SPEC-002 Q7), an invalid one `401`. */
  | 'sync'
  /** `/mcp`: the MCP server, which may also change data (PLAN-061 S2). */
  | 'mcp'
  /** `/mcp/readonly`: the same server, but every mutation is refused (SPEC-061 §4.3). */
  | 'mcp-readonly';

/** The two MCP addresses: keys only, every method, no cookie. */
export function isMcpArea(area: KeyArea): area is 'mcp' | 'mcp-readonly' {
  return area === 'mcp' || area === 'mcp-readonly';
}

export interface KeyRoute {
  readonly methods: readonly string[];
  /** The matched route's URL pattern, as Fastify reports it in `routeOptions.url`. */
  readonly url: string;
  readonly area: KeyArea;
}

/** Matches whatever the method is, for the MCP routes. */
export const ANY_METHOD: readonly string[] = ['*'];

/**
 * Every route that looks at an `Authorization: Bearer sfc_…` header. `api-key-routes.test.ts`
 * compares this table with the routes the app registers, so a new route under a server prefix
 * fails there until someone decides which side of this table it is on.
 */
export const KEY_ROUTES: readonly KeyRoute[] = [
  { methods: ['POST'], url: '/api/ops/:name', area: 'ops' },
  { methods: ['GET'], url: '/api/ops', area: 'ops' },
  { methods: ['GET'], url: '/files/:id', area: 'download' },
  { methods: ['POST'], url: '/files/upload', area: 'upload' },
  { methods: ['GET'], url: '/sync/bootstrap', area: 'sync' },
  { methods: ['GET'], url: '/sync/content', area: 'sync' },
  { methods: ['POST'], url: '/sync/mutate', area: 'sync' },
  { methods: ['GET'], url: '/sync/ws', area: 'sync' },
  // Every method: a wrong one is answered by the MCP route itself (405), after the key check.
  { methods: ANY_METHOD, url: '/mcp', area: 'mcp' },
  { methods: ANY_METHOD, url: '/mcp/readonly', area: 'mcp-readonly' },
];

/**
 * The entry for a matched route and method, or `undefined` when keys play no part there. `HEAD`
 * is what Fastify adds to every `GET` route, so it counts as `GET`: otherwise a `HEAD` request
 * with a key would fall back to the cookie.
 */
export function keyRouteOf(method: string, routeUrl: string | undefined): KeyRoute | undefined {
  if (routeUrl === undefined) return undefined;
  const asked = method === 'HEAD' ? 'GET' : method;
  return KEY_ROUTES.find(
    (route) =>
      route.url === routeUrl && (route.methods.includes('*') || route.methods.includes(asked)),
  );
}

// `Bearer`, any case, then a token that starts with the key prefix. The rest is kept whole, so a
// comma-separated list or a token with spaces in it is one malformed key (E6), never two. No
// lazy quantifier before the end anchor: with a long run of spaces it backtracks quadratically,
// and this runs before any authentication. Trailing blanks are trimmed afterwards.
const BEARER_KEY = /^bearer[ \t]+(sfc_.*)$/i;

/** The token of an `Authorization: Bearer sfc_…` header, whatever route; undefined for any other. */
export function bearerKeyToken(header: unknown): string | undefined {
  if (typeof header !== 'string') return undefined;
  const token = BEARER_KEY.exec(header)?.[1]?.trimEnd();
  // The regex is case-insensitive for the scheme only; the prefix itself is exact.
  return token?.startsWith(API_KEY_TOKEN_PREFIX) === true ? token : undefined;
}

export type CredentialUse =
  | { readonly use: 'key'; readonly token: string; readonly area: KeyArea }
  | { readonly use: 'session' }
  /** An MCP address without a key: there is no credential, and the cookie is never used. */
  | { readonly use: 'none'; readonly area: 'mcp' | 'mcp-readonly' };

type RequestFacts = Pick<FastifyRequest, 'method'> & {
  readonly headers: Pick<FastifyRequest['headers'], 'authorization'>;
  readonly routeOptions: Pick<FastifyRequest['routeOptions'], 'url'>;
};

/** The one decision (SPEC-060 §4.3): this request's key, or its session cookie. */
export function credentialFor(request: RequestFacts): CredentialUse {
  const route = keyRouteOf(request.method, request.routeOptions.url);
  if (route === undefined) return { use: 'session' };
  const token = bearerKeyToken(request.headers.authorization);
  if (token !== undefined) return { use: 'key', token, area: route.area };
  return isMcpArea(route.area) ? { use: 'none', area: route.area } : { use: 'session' };
}

/** A resolver's answer for a request that sent a key which doesn't work. */
export interface InvalidKey {
  readonly invalidKey: true;
}

/** What a resolver answers for a malformed, unknown or revoked key, or one whose owner is inactive. */
export const INVALID_KEY: InvalidKey = { invalidKey: true };

export function isInvalidKey(value: unknown): value is InvalidKey {
  return typeof value === 'object' && value !== null && Reflect.get(value, 'invalidKey') === true;
}

export const INVALID_KEY_MESSAGE =
  "This API key isn't valid. Check it, or create a new one in Settings → Account → Security.";

/**
 * The one answer for every kind of invalid key (SPEC-060 §4.3, AC-4): the same body, apart from
 * the correlation id, and the same headers, so nothing tells a revoked key from one that never
 * existed.
 */
export function sendInvalidKey(request: FastifyRequest, reply: FastifyReply): FastifyReply {
  return reply
    .code(401)
    .header('www-authenticate', 'Bearer realm="Surface"')
    .header('cache-control', 'no-store')
    .send(errorBody(request, 'UNAUTHENTICATED', INVALID_KEY_MESSAGE));
}

/**
 * A request made with a key: responses are `no-store` (file downloads keep SPEC-014's
 * `private, no-cache`) and `Vary: Authorization, Cookie` (SPEC-060 §4.3).
 */
export function keyResponseHeaders(request: RequestFacts, reply: FastifyReply): void {
  const credential = credentialFor(request);
  if (credential.use !== 'key') return;
  if (credential.area !== 'download') reply.header('cache-control', 'no-store');
  const existing = [reply.getHeader('vary') ?? []]
    .flat()
    .join(',')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  const merged = new Set(existing.map((part) => part.toLowerCase()));
  const extra = ['Authorization', 'Cookie'].filter((name) => !merged.has(name.toLowerCase()));
  reply.header('vary', [...existing, ...extra].join(', '));
}
