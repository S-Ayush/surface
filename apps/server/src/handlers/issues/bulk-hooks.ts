/** The types `bulk-update.ts` shares with `bulk-planning.ts`, apart so neither imports the other back. */
import type { LockedIssue } from '../../issues/lifecycle.js';
import type { IssueRow, UpdateCheck, UpdateIssueInput } from './core.js';
import type { PlanningInput } from './planning.js';

/** An element whose references resolved, with what the checks need. */
export interface BulkItem {
  readonly index: number;
  readonly sent: string;
  readonly issueId: string;
  readonly teamId: string;
  readonly statusId: string | undefined;
  readonly input: UpdateIssueInput;
  /** The neighbours as the caller wrote them: the key of one that did not resolve (part C). */
  readonly positionText?: SentPosition | undefined;
  /** Cycle, project, milestone and parent (SPEC-030 §4.1, SPEC-032 §4.2, SPEC-033 §4). */
  readonly planning?: PlanningInput | undefined;
}

/** What the handler adds around the four phases; the in-memory tests run without. */
export interface BulkHooks {
  /** Before the key and issue locks: takes the planning locks; answers status ids to lock too. */
  lock(items: readonly BulkItem[]): Promise<readonly string[]>;
  /** After the issue locks: reads what the plans need, once for the call. */
  load(items: readonly BulkItem[]): Promise<void>;
  /**
   * The element as it is to be checked, over the locked row. A refusal skips it, before the order
   * keys are laid out. `accept` follows for an element that also passes its checks.
   */
  plan(item: BulkItem, row: LockedIssue): BulkItem;
  accept(item: BulkItem): void;
  /** After its write, with the row as stored. */
  written(item: BulkItem, row: IssueRow, check: UpdateCheck): Promise<void>;
  /** After the last write. */
  finish(): Promise<void>;
}

/** The neighbours of a `position`, as the caller wrote them (absent: not given). */
export interface SentPosition {
  readonly after?: string | null | undefined;
  readonly before?: string | null | undefined;
}
