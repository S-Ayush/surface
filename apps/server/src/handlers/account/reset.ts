/**
 * The locked part of a password reset (SPEC-060 §4.6 rules 1, 3 and 4; PLAN-060 S3a), apart from
 * the route so the route and the race tests run the same code.
 *
 * Order, on the caller's one transaction:
 *
 *  1. `linkUser`: read the link's user. **No lock**, no write.
 *  2. `lockUser`: the user's row, `FOR NO KEY UPDATE`. Everything that can add a key for this
 *     user (`apiKey.create`, S3b), replace the link (`issueLink`) or change the password takes
 *     this lock too, so it waits here or we wait for it.
 *     Then `lockPasswordRow`, a new statement: a password change holds that row while it deletes
 *     the user's reset links, so it must come before the link row (SPEC-001 E17).
 *  3. `useLink`: **checks the link again** (`UPDATE … WHERE used_at IS NULL AND expires_at > now`)
 *     and uses it. A link used, replaced or expired while we waited fails here.
 *  4. The password, every session, the user's unused magic links (SPEC-001 E16), then every API
 *     key of the user. The revoke is a new statement after the lock, so it sees every key that
 *     committed under the lock before ours. A magic link in use holds the same user lock, so it
 *     either finished first (its session is ended by the statement above) or finds its link gone.
 *
 * `issueLink` locks the user and then deletes the user's links, so this order (user, then link)
 * is the same and the two can't deadlock. Using the link first would reverse it (E18).
 *
 * Every refusal returns `undefined` before anything is written, and the caller answers all of
 * them alike, so the answer reveals no more than it did before keys existed.
 */
import type { RevokedApiKey } from '../../auth/api-keys.js';
import type { SessionSelection } from '../../auth/store.js';
import type {
  linkUser,
  LinkDb,
  lockPasswordRow,
  setPasswordHash,
  useLink,
} from '../../mail/link-tokens.js';

/** What a reset reads and writes. `AccountStore` extends it, and tests pass a fake. */
export interface ResetStore {
  /**
   * The user a link belongs to, read **without locking** (SPEC-060 §4.6 rule 3). A reset calls
   * it first, to know whose row to lock; `useLink` then checks the link again.
   */
  linkUser: typeof linkUser;
  /** Locks the user's row `FOR NO KEY UPDATE`; false when it is gone (SPEC-060 §4.6 rule 1). */
  lockUser(db: LinkDb, userId: string): Promise<boolean>;
  lockPasswordRow: typeof lockPasswordRow;
  useLink: typeof useLink;
  /** Deletes the user's unused magic links (SPEC-001 E16). Call it only while holding the lock. */
  cancelMagicLinks(db: LinkDb, userId: string): Promise<void>;
  setPasswordHash: typeof setPasswordHash;
  /** Deletes sessions and returns their ids, for closing their sockets after the commit. */
  endSessions(db: LinkDb, userId: string, which: SessionSelection): Promise<string[]>;
  /**
   * Revokes every active key of the user in this transaction, `revokedById` null for a reset, and
   * returns them for the audit lines. Call it only while holding the user's lock.
   */
  revokeApiKeys(
    db: LinkDb,
    userId: string,
    options: { readonly at: Date; readonly revokedById: string | null },
  ): Promise<RevokedApiKey[]>;
}

export interface ResetOutcome {
  readonly userId: string;
  /** Ids of the sessions that ended, for closing their sockets once the transaction commits. */
  readonly ended: string[];
  /** For the `api_key.revoked` audit lines, written after the commit. */
  readonly revokedKeys: RevokedApiKey[];
}

export async function resetPassword(
  store: ResetStore,
  db: LinkDb,
  {
    token,
    passwordHash,
    at,
  }: { readonly token: string; readonly passwordHash: string; readonly at: Date },
): Promise<ResetOutcome | undefined> {
  const linkOwner = await store.linkUser(db, 'passwordReset', token, at);
  if (linkOwner === undefined) return undefined; // unknown, used, expired: nothing locked
  if (!(await store.lockUser(db, linkOwner))) return undefined;
  // Before the link row: a password change takes these two in this order (SPEC-001 E17).
  await store.lockPasswordRow(db, linkOwner);
  const userId = await store.useLink(db, 'passwordReset', token, at);
  if (userId === undefined) return undefined; // used, replaced or expired while we waited
  // A link has one user. If it ever named another than the one we locked, the writes below would
  // not be under the right lock: stop, and the caller's transaction rolls back.
  if (userId !== linkOwner) throw new Error('A reset link changed owner while it was used.');
  await store.setPasswordHash(db, userId, passwordHash, at);
  // Every session of the user ends, wherever it is (SPEC-001 E10).
  const ended = await store.endSessions(db, userId, { all: true });
  // A login link asked for before the reset must not sign in after it (SPEC-001 E16). Reset links
  // are not touched.
  await store.cancelMagicLinks(db, userId);
  // A key made by whoever had the account must not survive its recovery (SPEC-060 Q4). No
  // `revokedById`: nobody signed in did this.
  const revokedKeys = await store.revokeApiKeys(db, userId, { at, revokedById: null });
  return { userId, ended, revokedKeys };
}
