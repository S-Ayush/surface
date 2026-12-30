// Text typed into a reply or a comment edit and not yet sent, kept on this device so leaving the
// issue (one click, in the Inbox) doesn't lose it (SPEC-040 §7). The comment box at the end of the
// timeline has the synced draft instead. Removed when sent, cancelled or emptied, and on sign out.
import type { DocNodeJSON } from '@surface/domain';

const PREFIX = 'surface.unsent.';

export interface Unsent {
  readonly doc: DocNodeJSON;
  /** An edit: the body and version it began from. */
  readonly initial?: DocNodeJSON;
  readonly base?: number;
}

const key = (me: string, name: string) => `${PREFIX}${me}.${name}`;

export function readUnsent(me: string | null, name: string): Unsent | undefined {
  if (me === null) return undefined;
  try {
    const stored = window.localStorage.getItem(key(me, name));
    if (stored === null) return undefined;
    const value = JSON.parse(stored) as Unsent;
    return typeof value.doc === 'object' ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Nothing is written without a session: signing out has just removed it all. */
export function writeUnsent(me: string | null, name: string, value: Unsent | undefined): void {
  if (me === null) return;
  try {
    if (value === undefined) window.localStorage.removeItem(key(me, name));
    else window.localStorage.setItem(key(me, name), JSON.stringify(value));
  } catch {
    // Private windows or a full store: the text lasts as long as the page.
  }
}

export function clearUnsent(): void {
  try {
    const all = Array.from({ length: window.localStorage.length }, (_, i) =>
      window.localStorage.key(i),
    );
    for (const name of all) {
      if (name?.startsWith(PREFIX)) window.localStorage.removeItem(name);
    }
  } catch {
    // Nothing was stored.
  }
}
