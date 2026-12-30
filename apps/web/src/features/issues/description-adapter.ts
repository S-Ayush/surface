// What the shared save controller (`features/content/content-saver.ts`) needs to know about an
// issue's description (SPEC-045 §4.1): its sentences, its stale-version refusal and which queued
// mutations change it.
import { DESCRIPTION_MESSAGES, DOC_MAX_BYTES, docJsonBytes } from '@surface/domain';
import { editableDoc, validateDoc } from '@surface/editor/schema';
import type { ContentAdapter, ContentSendResult } from '../content/content-saver.js';

/** The banner's message (§3.4 item 3). */
export const DESCRIPTION_CONFLICT_MESSAGE = 'Someone else changed this while you were editing.';

/**
 * After the page closed nothing shows the text any more, so a save the saver can't make is said
 * in a toast (SPEC-012 D31). `subject`: the issue, as the user knows it ("ENG-42").
 */
export function descriptionNotSavedMessage(subject: string): string {
  return `Your latest changes to the ${subject} description weren't saved. Open ${subject} and add them again.`;
}

/** The issue was deleted or archived, or the person can't see it any more (SPEC-045 E-6). */
export function descriptionLostMessage(subject: string): string {
  return `Your latest changes to the ${subject} description weren't saved. Copy them to keep them.`;
}

/** The detached conflict: someone else's save stands, so the text held wasn't sent. */
export function descriptionConflictAfterCloseMessage(subject: string): string {
  return `Someone changed the ${subject} description, so your latest changes weren't saved. Open ${subject} and add them again.`;
}

/**
 * The store went away (the session changed, or it lost its queue to another tab) with a save
 * unanswered or text unsent: the saver can't tell whether the save landed, and can send nothing
 * more. A reload opens a working store.
 */
export function descriptionAbandonedMessage(subject: string): string {
  return `Surface stopped saving the ${subject} description, so your latest changes may not be saved. Reload the page and check ${subject}.`;
}

/** The outcome of a dispatch, mapped: the stale-base `CONFLICT` is the banner, the rest a toast. */
export function descriptionSendResult(
  outcome:
    | { readonly status: 'confirmed' }
    | {
        readonly status: 'rejected' | 'withdrawn';
        readonly error: { code: string; message: string };
      },
): ContentSendResult {
  if (outcome.status === 'confirmed') return { kind: 'confirmed' };
  // An archived or deleted issue is `CONFLICT` too, with its own message ("ENG-42 was deleted.
  // Restore it to edit it."): that is a refusal to show, not the description banner.
  if (outcome.error.code === 'CONFLICT' && outcome.error.message === DESCRIPTION_MESSAGES.stale) {
    return { kind: 'conflict' };
  }
  return { kind: 'refused', message: outcome.error.message };
}

/** Whether a mutation changes `issueId`'s description: a save, or the create (SPEC-011 §6.2). */
export function changesDescription(op: string, input: unknown, issueId: string): boolean {
  const key = op === 'issue.updateDescription' ? 'issue' : op === 'issue.create' ? 'id' : null;
  if (key === null || typeof input !== 'object' || input === null) return false;
  const value: unknown = Reflect.get(input, key);
  return typeof value === 'string' && value.toLowerCase() === issueId.toLowerCase();
}

/** The description, as `ContentSaver` saves it. */
export const DESCRIPTION_ADAPTER: ContentAdapter = {
  staleMessage: DESCRIPTION_MESSAGES.stale,
  failedMessage: "Couldn't save the description. Try again.",
  notSaved: descriptionNotSavedMessage,
  lost: descriptionLostMessage,
  conflictAfterClose: descriptionConflictAfterCloseMessage,
  abandoned: descriptionAbandonedMessage,
};

/** The issue page's description: a conflict is merged, or asked about (SPEC-045 §4.3). */
export const ISSUE_DESCRIPTION_ADAPTER: ContentAdapter = {
  ...DESCRIPTION_ADAPTER,
  valid: (doc) => validateDoc(doc).ok && docJsonBytes(doc) <= DOC_MAX_BYTES.description,
  readable: (doc) => editableDoc(doc) !== null,
};
