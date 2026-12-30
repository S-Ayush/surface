// What the issue and lifecycle commands act on. Apart from the hooks, so the right-click menu can
// name these types without importing the hooks that read its source.
import type { DocNodeJSON, IssueLifecycle } from '@surface/domain';

/** The issue a command acts on: the focused row, or the open page. */
export interface IssueSubject {
  readonly id: string;
  /** `ENG-42`; null while the number is pending. */
  readonly identifier: string | null;
  readonly title: string;
  readonly teamKey: string;
  readonly lifecycle: IssueLifecycle;
  /** The replica holds it, live, and the viewer may change it (the page isn't read-only). */
  readonly editable: boolean;
  /** Why it can't be edited here, when its lifecycle doesn't say. */
  readonly blocked?: string;
  /** For "Copy issue as Markdown": the page has it once PLAN-012 S4b mounts the description. */
  readonly description?: DocNodeJSON | null;
  /**
   * For "Copy pre-filled create issue URL": a reader of what the page itself holds of the
   * description, apart from the replica. It is called only when that command runs, inside its
   * `try`, never while the subject is built (every command builds it, so it must not parse a row).
   * It gives undefined for no answer yet, null for loaded and empty, else the document. A live page
   * and a list row leave it out: their content is read from the replica, and only when ready.
   */
  readonly pageDescription?: () => DocNodeJSON | null | undefined;
}

/** An archived or deleted issue, or a live one, as the lifecycle commands act on it. */
export interface LifecycleSubject {
  readonly id: string;
  /** `ENG-42`; null while the number is pending (a pending issue is live). */
  readonly identifier: string | null;
  readonly title: string;
  readonly lifecycle: IssueLifecycle;
  /** When it was deleted, if known: Restore stops at its `purgeAfter` (D6). */
  readonly deletedAt?: string | null;
}
