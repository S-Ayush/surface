// The savers still holding an issue's description, per store, and what other features may ask of
// them. Kept apart from the editor so the comment box can reach a saver without importing it.
import type { SyncStore } from '@surface/sync-client';
import { overlayManager } from '@surface/ui';
import type { ContentSaver } from '../content/content-saver.js';

/**
 * The savers still holding an issue's description, per store (SPEC-012 D31): a page that opens the
 * issue again takes its saver back (and shows the text it holds), so two never race. Keyed by the
 * store, so a new session never meets one; a saver leaves once it stops.
 */
const SAVERS = new WeakMap<SyncStore, Map<string, ContentSaver>>();

export function saversOf(store: SyncStore): Map<string, ContentSaver> {
  let savers = SAVERS.get(store);
  if (savers === undefined) {
    savers = new Map();
    SAVERS.set(store, savers);
  }
  return savers;
}

/** Savers holding text, so closing the tab can ask first (SPEC-045 AC-6). */
const GUARDED = new Set<ContentSaver>();
/** Toasts offering text that is nowhere else, until copied or dismissed. */
const OFFERED = new Set<string>();

function beforeUnload(event: BeforeUnloadEvent): void {
  for (const saver of GUARDED) {
    // Into the queue first, which survives a reload; what can't go there is asked about.
    saver.saveNow();
    if (saver.unsent) event.preventDefault();
  }
  const { visibleToasts, queuedToasts } = overlayManager.getSnapshot();
  if ([...visibleToasts, ...queuedToasts].some(({ id }) => OFFERED.has(id))) event.preventDefault();
}

// One listener for the tab: adding it again changes nothing.
const listen = () => {
  if (typeof window === 'undefined') return;
  window.addEventListener('beforeunload', beforeUnload);
};

/** Ask before a reload or close would lose what `saver` holds; safe to call again. */
export function guardUnload(saver: ContentSaver): void {
  listen();
  GUARDED.add(saver);
}

/** The saver stopped: it holds nothing. */
export function releaseUnload(saver: ContentSaver): void {
  GUARDED.delete(saver);
}

/** The toast `id` offers text kept nowhere else: ask before a reload drops it. */
export function guardOffered(id: string): void {
  listen();
  OFFERED.add(id);
}

/**
 * `Ctrl+M` / "Comment" (SPEC-012 §3.6): the description is saved first, so the text the user was
 * typing is on its way before focus moves to the comment box. `saveNow` does nothing when the
 * text is unchanged.
 */
export function commentFromDescription(
  store: SyncStore,
  issueId: string,
  focusComment: () => void,
): void {
  saversOf(store).get(issueId)?.saveNow();
  focusComment();
}
