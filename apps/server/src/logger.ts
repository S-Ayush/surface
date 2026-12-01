/**
 * Structured JSON logging (SPEC-004 §10).
 *
 * Secrets never reach the logs: sensitive fields are redacted by path, and
 * tokens carried in URLs (magic links, resets, invites) are masked before the
 * request URL is logged.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  pino,
  stdSerializers,
  type DestinationStream,
  type Logger,
  type LoggerOptions,
} from 'pino';
import { isServerPath } from '@surface/sync-protocol';
import type { Config } from './config.js';

export const REDACTED = '[REDACTED]';

const SENSITIVE_KEYS = [
  'password',
  'newPassword',
  'currentPassword',
  'token',
  'secret',
  'sessionSecret',
  'apiKey',
  // SPEC-060 §4.1: an API key's stored hash (a row read from `api_keys` has it as `key_hash`).
  'keyHash',
  'key_hash',
  'cookie',
  'authorization',
];

/** Redaction paths: header paths plus sensitive keys up to three levels deep. */
export const REDACT_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
  ...SENSITIVE_KEYS.flatMap((key) => [key, `*.${key}`, `*.*.${key}`]),
];

/** Query parameters whose values are credentials. */
const SENSITIVE_QUERY_PARAMS = new Set(['token', 'code', 'secret', 'password', 'key']);

/**
 * An invite link's path, `/invite/<token>` or `/api/invite/<token>`. Case-insensitive: the web
 * router ignores case (TanStack's default), so `/Invite/<token>` opens the invite page.
 */
const INVITE_PATH = /^\/(?:api\/)?invite\//i;

/** Path shapes that carry a credential; `maskInvites` masks the invite one (another needs its own). */
const SENSITIVE_PATH_PATTERNS: RegExp[] = [INVITE_PATH];

/**
 * The URL as it is logged: credentials masked in path segments and query values; and for the
 * app's own routes (anything outside `SERVER_PREFIXES`) no query string at all, because filters,
 * search text and pre-filled issue text travel in it (SPEC-023 §5.3 item 9, E47; SPEC-021 §3.3).
 * A fragment is dropped first: browsers don't send one, but other clients can.
 */
export function redactUrl(url: string): string {
  const hash = url.indexOf('#');
  const target = stripOrigin(hash === -1 ? url : url.slice(0, hash));
  const queryStart = target.indexOf('?');
  const rawPath = queryStart === -1 ? target : target.slice(0, queryStart);
  const query = queryStart === -1 ? '' : target.slice(queryStart + 1);

  // Whether the query is kept is decided on the path as sent, never on a normalized one: a path
  // that only becomes a server path after decoding or collapsing is treated as an app path.
  const keepQuery = isServerPath(rawPath);

  const display = collapseSlashes(decodePath(rawPath));
  // An encoded slash and a backslash are slashes (`/invite%2F<token>`, `/invite%5C<token>`).
  const slashed = collapseSlashes(display.replace(/%2f|%5c|\\/gi, '/'));
  // A raw client can send dot segments that cancel part of the path, so the path is judged as
  // sent and as resolved; a match in either masks (SPEC-004 §10).
  const resolved = resolveDots(slashed);
  const path = SENSITIVE_PATH_PATTERNS.some(
    (pattern) => pattern.test(slashed) || pattern.test(resolved),
  )
    ? maskInvites(slashed, resolved)
    : display;
  if (!query || !keepQuery) return path;

  const params = query.split('&').map((pair) => {
    const eq = pair.indexOf('=');
    const name = decodeURIComponentSafe(eq === -1 ? pair : pair.slice(0, eq));
    return SENSITIVE_QUERY_PARAMS.has(name.toLowerCase()) && eq !== -1
      ? `${pair.slice(0, eq)}=${REDACTED}`
      : pair;
  });
  return `${path}?${params.join('&')}`;
}

/** `[userinfo@]host[:port]` as the router accepts it; anything else is malformed. */
const VALID_AUTHORITY = /^(?:[^@]*@)?(?:\[[0-9a-f:.]+\]|[a-z0-9._-]*)(?::[0-9]*)?$/i;

/**
 * The request target without a scheme and authority (`http://user:pass@h:80/x` is `/x`): a client
 * may send the absolute form, and its user info must never be logged.
 *
 * A malformed authority (`http://h:8443invite/TOK`, `http://h%2Finvite/TOK`, `http://h\invite\TOK`)
 * is never trusted to end where it seems to: find-my-way answers it 400 through `URL.parse`
 * (find-my-way 9.10.0 `getPathFromAbsoluteUrl`; read, not run), but another parser or proxy may
 * read the part after it as a route, so the whole path is masked. Valid hosts are unaffected.
 */
function stripOrigin(url: string): string {
  const match = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(url);
  if (!match) return url;
  if (!VALID_AUTHORITY.test(match[1] ?? '')) return `/${REDACTED}`;
  return url.slice(match[0].length);
}

/**
 * The text to log for a path that is an invite link as sent or once resolved. The logged text is
 * the resolved form, which drops what `..` cancelled (`/invite/TOK/..` is `/invite`), with the
 * segment after every `invite` segment masked, wherever it is (`/invite/A/invite/B`). If a segment
 * that followed an `invite` in either form is still in the text (`/invite/T/T`), nothing is
 * trusted and the whole path is masked. Every step is linear in the path.
 */
function maskInvites(slashed: string, resolved: string): string {
  const tokens = new Set<string>();
  for (const form of [slashed, resolved]) {
    const segments = form.split('/');
    segments.forEach((segment, i) => {
      const token = segments[i + 1];
      if (segment.toLowerCase() === 'invite' && token !== undefined) tokens.add(token);
    });
  }
  for (const structure of ['', '.', '..', REDACTED]) tokens.delete(structure);

  const segments = resolved.split('/');
  const masked = segments.map((segment, i) =>
    segment !== '' && segments[i - 1]?.toLowerCase() === 'invite' ? REDACTED : segment,
  );
  return masked.some((segment) => tokens.has(segment)) ? `/${REDACTED}` : masked.join('/');
}

/** Removes `.` and `..` segments from a path that starts with `/`. */
function resolveDots(path: string): string {
  const out: string[] = [];
  for (const segment of path.split('/')) {
    if (segment === '.') continue;
    if (segment === '..') {
      if (out.length > 1) out.pop();
      continue;
    }
    out.push(segment);
  }
  return out.join('/') || '/';
}

function collapseSlashes(path: string): string {
  return `/${path}`.replace(/\/{2,}/g, '/');
}

/** C0 and C1 controls, and the Unicode line and paragraph separators. */
function hasControlChar(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
      return true;
    }
  }
  return false;
}

/**
 * Percent-escapes decoded once, as the router does (`/%69nvite/<token>` reaches the invite route),
 * run by run, so one malformed escape doesn't stop the valid ones from being decoded. Reserved
 * escapes (`%2F`) stay, and so does anything that would decode to a control character, so a
 * logged path can't carry a line break. Never throws.
 */
function decodePath(path: string): string {
  return path.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    try {
      const decoded = decodeURI(run);
      if (!hasControlChar(decoded)) return decoded;
    } catch {
      // a malformed UTF-8 sequence: decode the printable ASCII escapes one by one
    }
    return run.replace(/%[0-9a-f]{2}/gi, (escape) => {
      const code = parseInt(escape.slice(1), 16);
      return code >= 0x20 && code < 0x7f ? decodeURI(escape) : escape;
    });
  });
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function loggerOptions(config: Pick<Config, 'logLevel'>): LoggerOptions {
  return {
    level: config.logLevel,
    base: undefined, // no pid/hostname noise; containers add their own metadata
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label) => ({ level: label }) },
    redact: { paths: REDACT_PATHS, censor: REDACTED },
    serializers: {
      req: (req: FastifyRequest) => ({
        method: req.method,
        url: redactUrl(req.url),
        remoteAddress: req.ip,
      }),
      res: (res: FastifyReply) => ({ statusCode: res.statusCode }),
      err: stdSerializers.err,
    },
  };
}

export function createLogger(
  config: Pick<Config, 'logLevel'>,
  destination?: DestinationStream,
): Logger {
  return destination ? pino(loggerOptions(config), destination) : pino(loggerOptions(config));
}
