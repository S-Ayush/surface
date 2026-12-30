/**
 * `IssueAccess` over the operation's Postgres transaction, and the issue output shapes
 * (SPEC-011 §6.1). The rows an output names (team, status, users, labels) are read in one query
 * each for a whole page. Every one of them is visible to whoever sees the issue: its team's status
 * and labels or workspace labels (INV-06), and users, who are workspace-wide.
 */
import { overwriteGuard } from '../overwrite-guard.js';
import {
  issueIdentifier,
  issueUrl,
  isStatusCategory,
  summariseReactions,
  type DocNodeJSON,
} from '@surface/domain';
import { docToMarkdown } from '@surface/editor/schema';
import { descriptionDoc } from './core.js';
import { linkMentions } from '../../mentions/link.js';
import { linkLookup, mentionLabels, userNames } from '../../mentions/lookups.js';
import type { IssueOutputSchema } from '@surface/operations';
import { and, asc, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { LOCKS } from '../../db/locks.js';
import {
  issueContent,
  issues,
  issueSearchText,
  labels,
  reactions,
  teams,
  users,
  workflowStatuses,
} from '../../db/schema/index.js';
import type { HandlerContext } from '../../executor/context.js';
import { visibleTo } from '../../executor/list.js';
import { claimInlineFiles, claimStore } from '../../files/claim.js';
import { historyAccess } from '../../issues/history.js';
import { identifiersOf, lockIssueForWrite, lockIssuesForWrite } from '../../issues/lifecycle.js';
import { newIssuePosition } from '../../issues/numbering.js';
import { attachmentsByIssue } from '../attachment/access.js';
import type { IssueAccess, IssueRow, IssueTeam, IssueWriteContext } from './core.js';

type IssueOutput = z.input<typeof IssueOutputSchema>;

const teamColumns = {
  id: teams.id,
  key: teams.key,
  defaultStatusId: teams.defaultStatusId,
  estimateScale: teams.estimateScale,
  estimateExtended: teams.estimateExtended,
  estimateAllowZero: teams.estimateAllowZero,
  triageEnabled: teams.triageEnabled,
};

export function issueAccess(ctx: HandlerContext): IssueAccess {
  const { tx } = ctx;
  return {
    async shareTeam(teamId) {
      const [row] = await tx
        .select(teamColumns)
        .from(teams)
        .where(eq(teams.id, teamId))
        .for('share');
      return row;
    },
    async readTeam(teamId): Promise<IssueTeam | undefined> {
      const [row] = await tx.select(teamColumns).from(teams).where(eq(teams.id, teamId));
      return row;
    },
    async shareStatus(statusId) {
      const [row] = await tx
        .select({
          id: workflowStatuses.id,
          teamId: workflowStatuses.teamId,
          category: workflowStatuses.category,
        })
        .from(workflowStatuses)
        .where(eq(workflowStatuses.id, statusId))
        .for('key share');
      return row;
    },
    teamStatuses: (teamId) =>
      tx
        .select({
          id: workflowStatuses.id,
          teamId: workflowStatuses.teamId,
          category: workflowStatuses.category,
        })
        .from(workflowStatuses)
        .where(eq(workflowStatuses.teamId, teamId))
        .orderBy(asc(workflowStatuses.position)),
    shareLabels: (labelIds) =>
      tx
        .select()
        .from(labels)
        .where(inArray(labels.id, [...labelIds]))
        .orderBy(asc(labels.id))
        .for('key share'),
    readLabels: (labelIds) =>
      tx
        .select()
        .from(labels)
        .where(inArray(labels.id, [...labelIds])),
    async statusCategory(statusId) {
      const [row] = await tx
        .select({ category: workflowStatuses.category })
        .from(workflowStatuses)
        .where(eq(workflowStatuses.id, statusId));
      return row?.category;
    },
    // The jitter comes from the executor (`ctx.order`), so tests can inject it (SPEC-020 §4.3).
    position: (teamId) => newIssuePosition(tx, teamId, () => ctx.order.jitter()),
    async lockOrder(exclusive = false) {
      // First in the lock order (SPEC-011 §4.8), held until the transaction ends: shared for a
      // move or a create, exclusive for a re-space (SPEC-020 §4.3 item 6).
      await tx.execute(
        exclusive
          ? sql`SELECT pg_advisory_xact_lock(${LOCKS.issueOrder}::bigint)`
          : sql`SELECT pg_advisory_xact_lock_shared(${LOCKS.issueOrder}::bigint)`,
      );
    },
    lockIssue: (issueId, mode) => lockIssueForWrite(tx, issueId, { actor: ctx.actor }, mode),
    lockIssues: (issueIds) => lockIssuesForWrite(tx, issueIds, { actor: ctx.actor }),
    identifiersOf: (rows) => identifiersOf(tx, rows),
    async readContent(issueId) {
      const [row] = await tx
        .select({ description: issueContent.description, version: issueContent.version })
        .from(issueContent)
        .where(eq(issueContent.issueId, issueId));
      return row;
    },
    userNames: (ids) => userNames(ctx, ids),
    claimFiles: (doc, issue) =>
      claimInlineFiles(
        claimStore(ctx),
        doc,
        { kind: 'issue', id: issue.id },
        ctx.actor,
        'description',
      ),
    async setSearchText(issueId, text) {
      // Server-only (§4.3): plain SQL in the content's transaction.
      await tx
        .insert(issueSearchText)
        .values({ issueId, descriptionText: text })
        .onConflictDoUpdate({ target: issueSearchText.issueId, set: { descriptionText: text } });
    },
    // Neighbour reads for a move (SPEC-020 §4.3): the actor's sync groups and an API key's teams,
    // in SQL, so an invisible issue answers exactly like an unknown id. Byte order, like the column.
    async neighbourKey(issueId) {
      const [row] = await tx
        .select({ sortOrder: issues.sortOrder })
        .from(issues)
        .where(and(eq(issues.id, issueId), visibleTo(ctx.actor, issues.syncGroups, issues.teamId)));
      return row?.sortOrder;
    },
    async visibleIds(issueIds) {
      // One statement whatever the number of ids, so its count says nothing about them.
      const rows = await tx
        .select({ id: issues.id })
        .from(issues)
        .where(
          and(
            sql`${issues.id} = ANY(${sql.param([...issueIds])}::uuid[])`,
            visibleTo(ctx.actor, issues.syncGroups, issues.teamId),
          ),
        );
      return new Set(rows.map((row) => row.id));
    },
    async visibleKeyAbove(key, excluding) {
      const [row] = await tx
        .select({ sortOrder: issues.sortOrder })
        .from(issues)
        .where(
          and(
            visibleTo(ctx.actor, issues.syncGroups, issues.teamId),
            isNull(issues.archivedAt),
            isNull(issues.deletedAt),
            notInArray(issues.id, [...excluding]),
            sql`${issues.sortOrder} COLLATE "C" > ${key}::text COLLATE "C"`,
          ),
        )
        .orderBy(sql`${issues.sortOrder} COLLATE "C"`)
        .limit(1);
      return row?.sortOrder;
    },
    async visibleKeyBelow(key, excluding) {
      const [row] = await tx
        .select({ sortOrder: issues.sortOrder })
        .from(issues)
        .where(
          and(
            visibleTo(ctx.actor, issues.syncGroups, issues.teamId),
            isNull(issues.archivedAt),
            isNull(issues.deletedAt),
            notInArray(issues.id, [...excluding]),
            sql`${issues.sortOrder} COLLATE "C" < ${key}::text COLLATE "C"`,
          ),
        )
        .orderBy(sql`${issues.sortOrder} COLLATE "C" DESC`)
        .limit(1);
      return row?.sortOrder;
    },
    // The order planner (SPEC-020 §4.3 item 6): every row, whoever can see it and whatever its
    // state, because a re-space rewrites hidden rows too. Nothing of it leaves the server.
    async keysAround(key, width, excluding) {
      const skip = excluding.length === 0 ? sql`true` : notInArray(issues.id, [...excluding]);
      const column = sql`${issues.sortOrder} COLLATE "C"`;
      const below = await tx
        .select({ id: issues.id, sortOrder: issues.sortOrder })
        .from(issues)
        .where(and(skip, sql`${column} < ${key}::text COLLATE "C"`))
        .orderBy(sql`${column} DESC`, sql`${issues.id} DESC`)
        .limit(width + 1);
      const above = await tx
        .select({ id: issues.id, sortOrder: issues.sortOrder })
        .from(issues)
        .where(and(skip, sql`${column} >= ${key}::text COLLATE "C"`))
        .orderBy(sql`${column}`, asc(issues.id))
        .limit(width + 1);
      return { below, above };
    },
    async lockOrderRows(ids) {
      if (ids.length === 0) return [];
      return tx
        .select({ id: issues.id, sortOrder: issues.sortOrder })
        .from(issues)
        .where(inArray(issues.id, [...ids]))
        .orderBy(asc(issues.id))
        .for('update');
    },
    ...historyAccess(tx),
  };
}

/**
 * `descriptionDoc`, and for a Markdown input the plain `@handle` and `ENG-42` made mentions
 * (SPEC-041 §4.3), with the size checked again on what will be stored. A project's overview is
 * read the same way.
 */
export async function descriptionInput(
  ctx: Pick<HandlerContext, 'tx' | 'actor'>,
  input: string | object,
): Promise<DocNodeJSON> {
  const doc = descriptionDoc(input);
  if (typeof input !== 'string') return doc;
  const linked = await linkMentions(doc, linkLookup(ctx));
  return linked === doc ? doc : descriptionDoc(linked);
}

/** The write context `createIssue` and `updateIssue` run with. */
export function issueWriteContext(ctx: HandlerContext): IssueWriteContext {
  return {
    access: issueAccess(ctx),
    assertOverwrite: overwriteGuard(ctx),
    repo: ctx.repo,
    emit: (event) => ctx.emit(event),
    now: ctx.now(),
    actor: ctx.actor,
    order: ctx.order,
    warn: (fields, message) => ctx.log.warn(fields, message),
  };
}

const iso = (value: Date | null): string | null => (value === null ? null : value.toISOString());

/** An issue's output without its reactions: everything `issue.list`'s summaries carry and more. */
export type IssueOutputWithoutReactions = Omit<
  IssueOutput,
  'reactions' | 'description' | 'version' | 'attachments'
>;

/**
 * Each row's output without its reactions, in the rows' order (§6.1), for callers whose schema has
 * none, like `issue.list`'s summaries (the executor strips the other full-only fields).
 */
export async function issueOutputsWithoutReactions(
  ctx: Pick<HandlerContext, 'tx' | 'publicUrl'>,
  rows: readonly IssueRow[],
): Promise<IssueOutputWithoutReactions[]> {
  if (rows.length === 0) return [];
  const { tx, publicUrl } = ctx;
  if (publicUrl === undefined) throw new Error('Issue outputs need the executor’s publicUrl');
  const unique = (ids: (string | null)[]) => [
    ...new Set(ids.filter((id): id is string => id !== null)),
  ];
  const teamIds = unique(rows.map((r) => r.teamId));
  const statusIds = unique(rows.map((r) => r.statusId));
  const userIds = unique(rows.flatMap((r) => [r.assigneeId, r.creatorId, r.deletedById]));
  const labelIds = unique(rows.flatMap((r) => r.labelIds));

  const [teamRows, statusRows, userRows, labelRows] = [
    await tx.select({ id: teams.id, key: teams.key }).from(teams).where(inArray(teams.id, teamIds)),
    await tx
      .select({
        id: workflowStatuses.id,
        name: workflowStatuses.name,
        category: workflowStatuses.category,
      })
      .from(workflowStatuses)
      .where(inArray(workflowStatuses.id, statusIds)),
    userIds.length === 0
      ? []
      : await tx
          .select({ id: users.id, name: users.name })
          .from(users)
          .where(inArray(users.id, userIds)),
    labelIds.length === 0
      ? []
      : await tx
          .select({ id: labels.id, name: labels.name, color: labels.color })
          .from(labels)
          .where(inArray(labels.id, labelIds)),
  ];
  const keys = new Map(teamRows.map((t) => [t.id, t.key]));
  const statuses = new Map(statusRows.map((s) => [s.id, s]));
  const names = new Map(userRows.map((u) => [u.id, u.name]));
  const labelsById = new Map(labelRows.map((l) => [l.id, l]));
  const person = (id: string | null) => {
    const name = id === null ? undefined : names.get(id);
    return id === null || name === undefined ? null : { id, name };
  };

  return rows.map((row) => {
    const teamKey = keys.get(row.teamId);
    const status = statuses.get(row.statusId);
    const creator = person(row.creatorId);
    if (teamKey === undefined || status === undefined || creator === null) {
      // Foreign keys guarantee all three; a miss is a bug, never input.
      throw new Error(`Issue ${row.id} references a missing team, status or creator`);
    }
    if (!isStatusCategory(status.category) || row.number === null) {
      throw new Error(`Issue ${row.id} has an unknown status category or no number`);
    }
    const identifier = issueIdentifier(teamKey, row.number);
    return {
      id: row.id,
      identifier,
      teamKey,
      title: row.title,
      status: { id: status.id, name: status.name, category: status.category },
      priority: row.priority,
      assignee: person(row.assigneeId),
      // A label deleted before the cascade reaches this issue is skipped (SPEC-010 §5).
      labels: row.labelIds.flatMap((id) => {
        const label = labelsById.get(id);
        return label === undefined ? [] : [label];
      }),
      estimate: row.estimate,
      dueDate: row.dueDate,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      completedAt: iso(row.completedAt),
      archivedAt: iso(row.archivedAt),
      deletedAt: iso(row.deletedAt),
      deletedBy: person(row.deletedById),
      // Absolute, on `SURFACE_URL`, as Linear's (§6.1, D11).
      url: issueUrl(publicUrl, identifier, row.title),
      creator,
      startedAt: iso(row.startedAt),
      canceledAt: iso(row.canceledAt),
      // SPEC-021 §6: a view's server rows keep the manual order and name their team.
      sortOrder: row.sortOrder,
      teamId: row.teamId,
    };
  });
}

/** Stored descriptions passed `validateDoc` on write (§4.3); this only narrows the `jsonb` type. */
function isDoc(value: unknown): value is DocNodeJSON {
  return typeof value === 'object' && value !== null && 'type' in value && value.type === 'doc';
}

/**
 * The full output of each row, in the rows' order (§6.1), with the issue's own reactions and its
 * description, as Markdown and as editor JSON (Q12), with its version.
 */
export async function issueOutputs(
  ctx: Pick<HandlerContext, 'tx' | 'publicUrl' | 'actor'>,
  rows: readonly IssueRow[],
): Promise<IssueOutput[]> {
  if (rows.length === 0) return [];
  const outputs = await issueOutputsWithoutReactions(ctx, rows);
  // The issue's own reactions (commentId null, SPEC-013 §4.2, D8): rows of the issue, so whoever
  // sees it sees them. At most 20 emoji per issue (D15).
  const reactionRows = await ctx.tx
    .select({
      issueId: reactions.issueId,
      userId: reactions.userId,
      emoji: reactions.emoji,
      createdAt: reactions.createdAt,
    })
    .from(reactions)
    .where(
      and(
        inArray(
          reactions.issueId,
          rows.map((r) => r.id),
        ),
        isNull(reactions.commentId),
      ),
    );
  const contentRows = await ctx.tx
    .select({
      issueId: issueContent.issueId,
      description: issueContent.description,
      version: issueContent.version,
    })
    .from(issueContent)
    .where(
      inArray(
        issueContent.issueId,
        rows.map((r) => r.id),
      ),
    );
  const contents = new Map(contentRows.map((c) => [c.issueId, c]));
  // SPEC-014 §6.2: an issue's attachments, oldest first (at most 100, D20).
  const attachmentLists = await attachmentsByIssue(
    ctx,
    rows.map((r) => r.id),
  );
  const viewerId = ctx.actor.userId ?? null;
  const label = await mentionLabels(
    ctx,
    contentRows.flatMap((c) => (isDoc(c.description) ? [c.description] : [])),
  );
  return outputs.map((output) => {
    const content = contents.get(output.id);
    if (content === undefined || !isDoc(content.description)) {
      // Every issue gets its content row in its creating transaction (PLAN-011 S6).
      throw new Error(
        `Issue ${output.id} has no IssueContent row (created before PLAN-011 S6). Recreate the development database.`,
      );
    }
    return {
      ...output,
      description: {
        markdown: docToMarkdown(content.description, label),
        json: { ...content.description },
      },
      version: content.version,
      attachments: attachmentLists.get(output.id) ?? [],
      reactions: summariseReactions(
        reactionRows.filter((r) => r.issueId === output.id),
        viewerId,
      ),
    };
  });
}

/** One row's full output. */
export async function issueOutput(
  ctx: Pick<HandlerContext, 'tx' | 'publicUrl' | 'actor'>,
  row: IssueRow,
): Promise<IssueOutput> {
  const [output] = await issueOutputs(ctx, [row]);
  if (output === undefined) throw new Error(`No output for issue ${row.id}`);
  return output;
}
