/**
 * Magic links and password reset over HTTP (SPEC-001 §3.2, §3.3, §6.1; PLAN-001 S4). Plain
 * routes, like sign-in: there is no actor yet.
 *
 * - `POST /auth/magic-link` and `POST /auth/forgot` answer the same `200` for every well-formed
 *   address, before looking anything up. The lookup, the link and the email happen after the
 *   answer is sent, so neither the body nor the timing tells whether an account exists (AC-5).
 *   An address the email schema refuses never gets this far: it fails the same format check for
 *   everyone (`emailProblem`).
 * - `POST /auth/magic {token}` uses a magic link and signs in. One transaction, in SPEC-001 E16's
 *   order: read the link's user without a lock, lock that user's row (`FOR NO KEY UPDATE`), lock
 *   the password row (`FOR SHARE`, a new statement), use the link (which checks it again), insert
 *   the session, and **last** end the browser's previous session. The emailed link opens a page
 *   that asks first, so a mail scanner opening it uses nothing, and another site can't sign the
 *   browser into someone else's account (login CSRF; like sign-in, another `Origin` is refused).
 * - `POST /auth/reset {token, password}` sets the password, ends every session of the user
 *   (E10), **revokes every API key of the user** and signs this browser in. One transaction, in
 *   SPEC-060 §4.6's order: read the link's user without a lock, lock that user's row
 *   (`FOR NO KEY UPDATE`), use the link (which checks it again), then write. So a key created
 *   under the same lock is revoked here, and a create that comes after finds its session gone;
 *   and the lock order matches `issueLink`'s (user, then links), so the two can't deadlock.
 *
 * Writes and the email they queue share one transaction (`withTransaction`): a link is stored
 * only if its email is queued, and the other way round.
 */
import {
  EMAIL_MAX_LENGTH,
  emailProblem,
  normaliseEmail,
  PASSWORD_MAX_LENGTH,
  passwordProblem,
} from '@surface/domain';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { lockUserRow, revokeUserApiKeys, runOnClient } from '../../auth/api-keys.js';
import { apiKeyRevokedLines } from '../../auth/audit.js';
import { logOnlyRecorder, type AuditRecorder } from '../../audit/store.js';
import { hashPassword } from '../../auth/password.js';
import { createSession, type NewSession } from '../../auth/session.js';
import type { SessionAuth } from '../../auth/sessions.js';
import { deleteUserSessions } from '../../auth/store.js';
import type { WithTransaction } from '../../executor/transaction.js';
import { errorBody } from '../../http/errors.js';
import type { EmailOutbox } from '../../jobs/email.js';
import type { Lifecycle } from '../../lifecycle.js';
import {
  activeUserByEmail,
  cancelMagicLinks,
  issueLink,
  LINK_REQUEST_COOLDOWN_MS,
  LINK_TOKEN_MAX_LENGTH,
  linkUser,
  lockCredentials,
  lockPasswordRow,
  setPasswordHash,
  useLink,
  workspaceName,
  type LinkDb,
  type LinkKind,
} from '../../mail/link-tokens.js';
import { magicLinkUrl, passwordResetUrl } from '../../mail/links.js';
import { ipKey, type AttemptStore, type Reservation } from '../../auth/attempts.js';
import { useMagicLink, type MagicLinkStore } from './magic.js';
import { resetPassword, type ResetStore } from './reset.js';
import { registerInviteRoutes } from '../invites/routes.js';
import type { InviteStore } from '../invites/store.js';
import { closeAfterResponse, newSession, sameOrigin, signedIn, unavailable } from './sign-in.js';

export const MAGIC_LINK_REQUEST_PATH = '/auth/magic-link';
export const MAGIC_LINK_PATH = '/auth/magic';
export const FORGOT_PATH = '/auth/forgot';
export const RESET_PATH = '/auth/reset';

/** What the routes read and write, on the route's transaction. Tests pass a fake. */
export interface AccountStore extends ResetStore, MagicLinkStore {
  activeUserByEmail(db: LinkDb, email: string): Promise<{ id: string; email: string } | undefined>;
  workspaceName(db: LinkDb): Promise<string>;
  issueLink: typeof issueLink;
  createSession(db: LinkDb, session: NewSession): Promise<{ id: string; token: string }>;
}

export const PG_ACCOUNT_STORE: AccountStore = {
  activeUserByEmail,
  workspaceName,
  issueLink,
  useLink,
  linkUser,
  lockCredentials,
  lockPasswordRow,
  cancelMagicLinks: (db, userId) => cancelMagicLinks(runOnClient(db), userId),
  lockUser: (db, userId) => lockUserRow(runOnClient(db), userId),
  revokeApiKeys: (db, userId, options) => revokeUserApiKeys(runOnClient(db), userId, options),
  setPasswordHash,
  createSession,
  endSessions: deleteUserSessions,
};

export interface AccountRouteDeps {
  readonly auth: SessionAuth;
  readonly lifecycle: Lifecycle;
  readonly secureCookies: boolean;
  readonly sessionSecret: string;
  /** `SURFACE_URL`'s origin: the only page that may sign in (login CSRF). */
  readonly allowedOrigin: string;
  /** `SURFACE_URL`: emailed links point here (SPEC-004 E3). */
  readonly publicUrl: string;
  readonly email: EmailOutbox;
  readonly withTransaction: WithTransaction;
  readonly store?: AccountStore;
  /** Invite acceptance's reads and writes (PLAN-001 S5); tests pass a fake. */
  readonly inviteStore?: InviteStore;
  /** The sign-in lockout's store, which counts refused invite accepts too (S9 review L2). */
  readonly attempts: AttemptStore;
  /** Closes these sessions' sockets with `4001` on every replica. */
  readonly closeSessions?: (sessionIds: readonly string[]) => void;
  /** Logs and stores audit lines (SPEC-071 §4.4). Default: log only. */
  readonly record?: AuditRecorder;
  readonly now?: () => Date;
  readonly hashPassword?: (password: string) => Promise<string>;
  /** The work a link request does after its answer is sent; tests await it. */
  readonly background?: (work: Promise<void>) => void;
}

const EmailBody = z.object({ email: z.string().max(EMAIL_MAX_LENGTH * 2) });
const Token = z.string().max(LINK_TOKEN_MAX_LENGTH);
const MagicBody = z.object({ token: Token });
const ResetBody = z.object({ token: Token, password: z.string().max(PASSWORD_MAX_LENGTH * 2) });

const NO_EMAIL: Readonly<Record<LinkKind, string>> = {
  magicLink:
    "Login links need email, which isn't set up on this server. Log in with your password.",
  passwordReset: 'Email isn’t set up on this server. Ask an Admin for a reset link.',
};

const USED_UP: Readonly<Record<LinkKind, string>> = {
  magicLink:
    'This login link has expired or was already used. Ask for a new one on the login page.',
  passwordReset: 'This reset link has expired or was already used. Ask for a new one.',
};

/** One counted try at a link; `refused` when the address is locked and the link is dead. */
interface LinkTry {
  readonly reservation: Reservation;
  readonly refused: boolean;
}

export function registerAccountRoutes(app: FastifyInstance, deps: AccountRouteDeps): void {
  const record = deps.record ?? logOnlyRecorder;
  const now = deps.now ?? (() => new Date());
  const store = deps.store ?? PG_ACCOUNT_STORE;
  const hash = deps.hashPassword ?? hashPassword;
  const background =
    deps.background ??
    ((work: Promise<void>) => {
      void work;
    });

  /**
   * Counts this try at a link token, like an invite accept, apart from password sign-in: one
   * address gets 20 dead links, and so 20 audit rows, in 15 minutes. A locked address is still
   * served when its link is live, so junk from one office never stops a colleague's real link.
   */
  const tryLink = async (
    request: FastifyRequest,
    kind: LinkKind,
    token: string,
  ): Promise<LinkTry> => {
    const at = now();
    const reservation = await deps.attempts.reserve(
      [`ip:links:${ipKey(request.ip).slice('ip:'.length)}`],
      at,
    );
    if (reservation.ok) return { reservation, refused: false };
    const owner = await deps.withTransaction((client) => store.linkUser(client, kind, token, at));
    return { reservation, refused: owner === undefined };
  };

  /** A token that opened nothing. A locked address's line is logged and not stored (§4.4). */
  const deadLink = async (
    request: FastifyRequest,
    reply: FastifyReply,
    kind: LinkKind,
    { reservation }: LinkTry,
  ) => {
    const reason = reservation.ok ? 'invalid_link' : 'locked';
    if (kind === 'magicLink') {
      await record(
        request.log,
        'auth.login_failed',
        { method: 'magic_link', reason, ip: request.ip },
        'login link refused',
      );
    } else {
      await record(
        request.log,
        'auth.password_reset_failed',
        { reason, ip: request.ip },
        'reset link refused',
      );
    }
    if (reservation.ok) {
      return reply.code(401).send(errorBody(request, 'UNAUTHENTICATED', USED_UP[kind]));
    }
    return reply
      .code(429)
      .header('retry-after', String(reservation.lockedForSeconds))
      .send(
        errorBody(
          request,
          'RATE_LIMITED',
          'Too many links that don’t work from this address. Try again in a few minutes.',
        ),
      );
  };

  /** The link worked, so its try doesn't count. */
  const liveLink = async ({ reservation }: LinkTry) => {
    if (reservation.ok) await deps.attempts.succeeded(reservation.attempt, '');
  };

  /** POST /auth/magic-link and /auth/forgot: the same answer, then the work (AC-5). */
  const requestLink = (kind: LinkKind) => async (request: FastifyRequest, reply: FastifyReply) => {
    if (!deps.lifecycle.everReady) return unavailable(request, reply);
    if (!deps.email.enabled) {
      return reply.code(404).send(errorBody(request, 'NOT_FOUND', NO_EMAIL[kind]));
    }
    const body = EmailBody.safeParse(request.body);
    const problem = body.success ? emailProblem(body.data.email) : 'Email is required';
    if (!body.success || problem !== undefined) {
      return reply.code(400).send(errorBody(request, 'INVALID_INPUT', `${problem}.`));
    }
    const email = normaliseEmail(body.data.email); // E2
    const at = now();
    const log = request.log;
    const work = deps
      .withTransaction(async (client) => {
        const user = await store.activeUserByEmail(client, email);
        if (user === undefined) return undefined;
        const link = await store.issueLink(client, kind, user.id, {
          now: at,
          cooldownMs: LINK_REQUEST_COOLDOWN_MS,
        });
        if (link === undefined) return { userId: user.id, sent: false };
        const url =
          kind === 'magicLink'
            ? magicLinkUrl(deps.publicUrl, link.token)
            : passwordResetUrl(deps.publicUrl, link.token);
        const name = await store.workspaceName(client);
        await deps.email.enqueue(client, {
          template: kind,
          to: user.email,
          workspaceName: name,
          link: url,
        });
        return { userId: user.id, sent: true };
      })
      .then(
        (outcome) => {
          // Never the email: it says who has an account (and may be mistyped into the field).
          if (outcome === undefined) log.info({ event: `${kind}.requested` }, 'no such account');
          else if (!outcome.sent) log.info({ event: `${kind}.requested`, ...outcome }, 'too soon');
          else log.info({ event: `${kind}.requested`, userId: outcome.userId }, 'link queued');
        },
        (error: unknown) => {
          log.error({ err: error, event: `${kind}.requested` }, 'could not queue the link');
        },
      );
    background(work);
    return reply.header('cache-control', 'no-store').send({ ok: true, result: {} });
  };

  app.post(MAGIC_LINK_REQUEST_PATH, requestLink('magicLink'));
  app.post(FORGOT_PATH, requestLink('passwordReset'));

  app.post(MAGIC_LINK_PATH, async (request, reply) => {
    if (!deps.lifecycle.everReady) return unavailable(request, reply);
    if (!sameOrigin(request, reply, deps.allowedOrigin)) return reply;
    const body = MagicBody.safeParse(request.body);
    if (!body.success) {
      return reply
        .code(400)
        .send(
          errorBody(
            request,
            'INVALID_INPUT',
            'This login link is incomplete. Open it from the email again.',
          ),
        );
    }
    const attempt = await tryLink(request, 'magicLink', body.data.token);
    if (attempt.refused) return deadLink(request, reply, 'magicLink', attempt);
    const at = now();
    const previous = await deps.auth.session(request);
    const signedIn = await deps.withTransaction(async (client) => {
      // The locked part (SPEC-001 E16): link's user, user lock, password lock, use the link.
      const userId = await useMagicLink(store, client, { token: body.data.token, at });
      if (userId === undefined) return undefined;
      const session = await store.createSession(client, newSession(request, userId, at));
      // Last, as password sign-in does: the session this browser had ends (SPEC-001 Q11).
      const ended =
        previous === undefined
          ? []
          : await store.endSessions(client, previous.userId, { only: previous.id });
      return { userId, session, ended };
    });
    // SPEC-001 §10. Expired, used or unknown look alike, and name no one.
    if (signedIn === undefined) return deadLink(request, reply, 'magicLink', attempt);
    await liveLink(attempt);
    closeAfterResponse(request, reply, signedIn.ended, deps.closeSessions);
    await record(
      request.log,
      'auth.login',
      {
        method: 'magic_link',
        userId: signedIn.userId,
        sessionId: signedIn.session.id,
        ip: request.ip,
      },
      'signed in',
    );
    return signIn(reply, signedIn.session, signedIn.userId);
  });

  app.post(RESET_PATH, async (request, reply) => {
    if (!deps.lifecycle.everReady) return unavailable(request, reply);
    if (!sameOrigin(request, reply, deps.allowedOrigin)) return reply;
    const body = ResetBody.safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send(errorBody(request, 'INVALID_INPUT', 'Enter a new password.'));
    }
    const problem = passwordProblem(body.data.password);
    if (problem !== undefined) {
      return reply.code(400).send(errorBody(request, 'INVALID_INPUT', `${problem}.`));
    }
    // A locked address with a dead link stops here, before argon2.
    const attempt = await tryLink(request, 'passwordReset', body.data.token);
    if (attempt.refused) return deadLink(request, reply, 'passwordReset', attempt);
    // Hashed before the transaction, so it holds no locks during argon2's work.
    const passwordHash = await hash(body.data.password);
    const at = now();
    const previous = await deps.auth.session(request);
    const reset = await deps.withTransaction(async (client) => {
      // The locked part (SPEC-060 §4.6): link's user, lock, use the link, password, sessions, keys.
      const done = await resetPassword(store, client, {
        token: body.data.token,
        passwordHash,
        at,
      });
      if (done === undefined) return undefined;
      const { userId, ended, revokedKeys } = done;
      // This browser's session ends too, if it was someone else's (SPEC-001 Q11).
      if (previous !== undefined && previous.userId !== userId) {
        ended.push(...(await store.endSessions(client, previous.userId, { only: previous.id })));
      }
      const session = await store.createSession(client, newSession(request, userId, at));
      return { userId, session, ended, revokedKeys };
    });
    if (reset === undefined) return deadLink(request, reply, 'passwordReset', attempt);
    await liveLink(attempt);
    closeAfterResponse(request, reply, reset.ended, deps.closeSessions);
    await record(
      request.log,
      'auth.password_reset',
      { userId: reset.userId, sessionId: reset.session.id, ip: request.ip },
      'password reset',
    );
    // After the commit, one line per key (SPEC-060 §6.2): ids and facts, never a token or hash.
    for (const line of apiKeyRevokedLines(reset.revokedKeys, { reason: 'password_reset' })) {
      await record(request.log, line.event, line.fields, line.message);
    }
    return signIn(reply, reset.session, reset.userId);
  });

  // Accepting an invite signs in the same way (PLAN-001 S5), with the same dependencies.
  registerInviteRoutes(app, {
    auth: deps.auth,
    lifecycle: deps.lifecycle,
    secureCookies: deps.secureCookies,
    sessionSecret: deps.sessionSecret,
    allowedOrigin: deps.allowedOrigin,
    withTransaction: deps.withTransaction,
    ...(deps.inviteStore ? { store: deps.inviteStore } : {}),
    attempts: deps.attempts,
    record,
    ...(deps.closeSessions ? { closeSessions: deps.closeSessions } : {}),
    now,
    hashPassword: hash,
  });

  function signIn(reply: FastifyReply, session: { id: string; token: string }, userId: string) {
    return signedIn(reply, deps, session, userId);
  }
}
