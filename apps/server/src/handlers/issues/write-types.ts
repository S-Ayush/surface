// The types the issue rules and the order planner (`order.ts`) share. They live here so the two do
// not import each other (a cycle `pnpm lint:deps` refuses); `core.ts` re-exports them.
import type { OverwriteGuard } from '../overwrite-guard.js';
import type {
  Actor,
  DocNodeJSON,
  EstimateScale,
  IssueLockMode,
  StatusCategory,
} from '@surface/domain';
import type { DomainEvent, OrderContext } from '../../executor/context.js';
import type { HistoryAccess } from '../../issues/history.js';
import type { UserNames } from '../../mentions/text.js';
import type { LockedIssue } from '../../issues/lifecycle.js';
import type { ModelRow } from '../../sync/models.js';
import type { Repo } from '../../sync/repo.js';

export type IssueRow = ModelRow<'Issue'>;
export type LabelRow = ModelRow<'Label'>;

/** What the issue rules read about a team. */
export interface IssueTeam {
  readonly id: string;
  readonly key: string;
  readonly defaultStatusId: string;
  readonly estimateScale: EstimateScale;
  readonly estimateExtended: boolean;
  readonly estimateAllowZero: boolean;
  readonly triageEnabled: boolean;
}

export interface StatusFacts {
  readonly id: string;
  readonly teamId: string;
  readonly category: StatusCategory;
}

/** An issue's IssueContent, as stored. */
export interface StoredContent {
  readonly description: unknown;
  readonly version: number;
}

/** Reads and locks, in the order of §4.8. Every method runs in the operation's transaction. */
export interface IssueAccess extends HistoryAccess, UserNames {
  /**
   * The order lock (SPEC-020 §4.3 item 3): first in the order, before every row lock. Shared for a
   * move or a create, **exclusive** for a re-space (item 6).
   */
  lockOrder(exclusive?: boolean): Promise<void>;
  /** The team row `FOR SHARE` (create); undefined when it is gone. */
  shareTeam(teamId: string): Promise<IssueTeam | undefined>;
  /** The team row without a lock (update, before the issue lock); undefined when it is gone. */
  readTeam(teamId: string): Promise<IssueTeam | undefined>;
  /** The status `FOR KEY SHARE`; undefined when it is gone. */
  shareStatus(statusId: string): Promise<StatusFacts | undefined>;
  /** The labels `FOR KEY SHARE`, locked in ascending id; labels that are gone are left out. */
  shareLabels(labelIds: readonly string[]): Promise<LabelRow[]>;
  /** Labels without a lock (the groups of labels being added). */
  readLabels(labelIds: readonly string[]): Promise<LabelRow[]>;
  /** The team's statuses without a lock, in `position` order (the Triage one, the first Canceled). */
  teamStatuses(teamId: string): Promise<StatusFacts[]>;
  /** A status's category without a lock (the issue's current status, for §4.6). */
  statusCategory(statusId: string): Promise<StatusCategory | undefined>;
  /** The team's next number and the new issue's sort key, under the counter lock (§4.5). */
  position(teamId: string): Promise<{ readonly number: number; readonly sortOrder: string }>;
  /**
   * `lockIssueForWrite` in `mode`, the mode the lifecycle rule table gives the operation
   * (SPEC-015 §4.3): in `edit`, archived and deleted issues are `CONFLICT` (§6.1).
   */
  lockIssue(issueId: string, mode: IssueLockMode): Promise<LockedIssue>;
  /**
   * `lockIssuesForWrite` (PLAN-022 S9a): a chunk's issues in **one statement, ascending id**,
   * filtered by the actor's groups and an API key's teams. A missing issue and an invisible one
   * are both absent; it never throws and applies no mode (a bulk call skips a refused element).
   */
  lockIssues(issueIds: readonly string[]): Promise<LockedIssue[]>;
  /** `ENG-42` for each row, in one plain read after the locks: the words of a refusal. */
  identifiersOf(
    rows: readonly {
      readonly id: string;
      readonly teamId: string;
      readonly number: number | null;
    }[],
  ): Promise<Map<string, string>>;
  /** The issue's IssueContent without a lock (the issue lock covers it); undefined when absent. */
  readContent(issueId: string): Promise<StoredContent | undefined>;
  /**
   * `claimInlineFiles(…, doc, issue, actor, 'description')` (SPEC-014 §4.3): the document to
   * store, or `INVALID_INPUT` on `description`.
   */
  claimFiles(
    doc: DocNodeJSON,
    issue: { readonly id: string; readonly teamId: string },
  ): Promise<DocNodeJSON>;
  /** Writes the server-only `issue_search_text` row (§4.3), in the content's transaction. */
  setSearchText(issueId: string, text: string): Promise<void>;
  /**
   * The order key of a move's neighbour, or undefined when it is gone or the actor can't see it
   * (their sync groups, then an API key's teams). Archived and deleted issues still answer (SPEC-020
   * §4.3 item 2). A plain read: neighbours are never locked.
   */
  neighbourKey(issueId: string): Promise<string | undefined>;
  /**
   * Which of these issues the actor can use now (their sync groups, then an API key's teams): one
   * plain read, no lock, always one statement even for no ids. Archived and deleted issues answer.
   * It is part C's check, after the locks, and K0's existence read after the checks (PLAN-022 S10,
   * design v8 4.4): an issue the actor lost since the lookup is left out, like an unknown one.
   */
  visibleIds(issueIds: readonly string[]): Promise<ReadonlySet<string>>;
  /**
   * The smallest key above `key` (byte order) among the live issues the actor can see, the issues
   * in `excluding` (the call's moved issues) left out; undefined when none (SPEC-020 §4.3 item 3).
   * The same visibility as `neighbourKey`, so a private issue never moves the answer.
   */
  visibleKeyAbove(key: string, excluding: readonly string[]): Promise<string | undefined>;
  /** The largest key below `key`, the same way. */
  visibleKeyBelow(key: string, excluding: readonly string[]): Promise<string | undefined>;
  /**
   * The issues next to `key` in the whole order, **every** issue whatever its state and whoever
   * can see it (a re-space rewrites hidden rows too, SPEC-020 §4.3 item 6): up to `width + 1` with
   * a key below `key`, nearest first, and up to `width + 1` at or above it, nearest first;
   * `excluding` left out. A plain read, no lock. Only the order planner uses it; its answer never
   * leaves the server.
   */
  keysAround(
    key: string,
    width: number,
    excluding: readonly string[],
  ): Promise<{ readonly below: OrderRow[]; readonly above: OrderRow[] }>;
  /**
   * `SELECT … FOR UPDATE` of these issues in **one statement, ascending id**, with no visibility
   * filter (a re-space locks hidden rows too); returns the rows that exist, with their keys, which
   * is the plan's re-read under the locks.
   */
  lockOrderRows(ids: readonly string[]): Promise<OrderRow[]>;
}

/** An issue's place in the order: what a re-space reads and rewrites. */
export interface OrderRow {
  readonly id: string;
  readonly sortOrder: string;
}

/** What the rules need from the operation besides reads and writes. */
export interface IssueWriteContext {
  /** Refuses a write over what the calling app can't show (SPEC-041 §4.5). */
  readonly assertOverwrite: OverwriteGuard;
  readonly access: IssueAccess;
  readonly repo: Repo;
  readonly emit: (event: DomainEvent) => void;
  readonly now: Date;
  /** The operation's actor: who history entries name (§4.4). */
  readonly actor: Actor;
  /**
   * `ctx.order` of the executor (SPEC-020 §4.3 item 6): the mode, the jitter and random sources
   * and the key limit.
   */
  readonly order: OrderContext;
  /** One `warn` line, with no issue ids or titles. */
  readonly warn: (fields: Record<string, unknown>, message: string) => void;
}
