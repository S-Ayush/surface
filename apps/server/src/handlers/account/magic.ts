/**
 * The locked part of using a magic link (SPEC-001 §3.2, E16; SPEC-060 §4.6), apart from the route so
 * the route and the race tests run the same code.
 *
 * Order, on the caller's one transaction (`READ COMMITTED`):
 *
 *  1. `linkUser`: read the link's user. **No lock**, no write.
 *  2. `lockUser`: the user's row, `FOR NO KEY UPDATE`, like password sign-in, a reset and
 *     `issueLink`.
 *  3. `lockCredentials`: the password row `FOR SHARE`, **a new statement**, so it takes a new
 *     snapshot after step 2's wait. A password change that leaves API keys alone doesn't lock the
 *     user's row but does lock this one (`FOR UPDATE`): with this lock it waits for the link use
 *     and then ends its session, or it commits first and the link use finds its link cancelled.
 *  4. `useLink`: **checks the link again** (unused, unexpired, user active) and uses it. A link
 *     cancelled by a reset or change, used, replaced or expired while we waited fails here.
 *
 * The caller then creates the session and, last, ends the browser's previous session, as password
 * sign-in does. Every refusal returns `undefined` before anything is written, all alike.
 */
import type { LinkDb, linkUser, lockCredentials, useLink } from '../../mail/link-tokens.js';

/** What using a magic link reads and locks. `AccountStore` extends it, and tests pass a fake. */
export interface MagicLinkStore {
  linkUser: typeof linkUser;
  /** Locks the user's row `FOR NO KEY UPDATE`; false when it is gone (SPEC-060 §4.6 rule 1). */
  lockUser(db: LinkDb, userId: string): Promise<boolean>;
  lockCredentials: typeof lockCredentials;
  useLink: typeof useLink;
}

/** The id of the user the link signs in, with that user's row and password row locked. */
export async function useMagicLink(
  store: MagicLinkStore,
  db: LinkDb,
  { token, at }: { readonly token: string; readonly at: Date },
): Promise<string | undefined> {
  const linkOwner = await store.linkUser(db, 'magicLink', token, at);
  if (linkOwner === undefined) return undefined; // unknown, used, expired: nothing locked
  if (!(await store.lockUser(db, linkOwner))) return undefined;
  await store.lockCredentials(db, linkOwner);
  const userId = await store.useLink(db, 'magicLink', token, at);
  if (userId === undefined) return undefined; // cancelled, used, replaced or expired while we waited
  // A link has one user. If it ever named another than the one we locked, the writes after this
  // would not be under the right locks: stop, and the caller's transaction rolls back.
  if (userId !== linkOwner) throw new Error('A login link changed owner while it was used.');
  return userId;
}
