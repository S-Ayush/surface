/**
 * The reads behind mentions (SPEC-041 §4.3, §5): each with the actor's visible groups and an API
 * key's teams, so an invisible row answers exactly like a missing one, and each one query per kind
 * however many mentions a response holds (§6).
 */
import {
  issueIdentifier,
  keyTeamLimit,
  visibleGroups,
  type DocNodeJSON,
  type MentionLabel,
} from '@surface/domain';
import { docMentions, mentionHref } from '@surface/editor/schema';
import { and, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { issues, projects, projectTeams, teams, users } from '../db/schema/index.js';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { HandlerContext } from '../executor/context.js';
import { visibleTo } from '../executor/list.js';
import type { LinkLookup } from './link.js';

type Reader = Pick<HandlerContext, 'tx' | 'actor'>;

/** The list as one array parameter: a long one must not become a parameter per value. */
const anyOf = (column: AnyPgColumn | SQL, values: readonly string[], type: 'text' | 'uuid'): SQL =>
  sql`${column} = ANY(${sql.param([...values])}::${sql.raw(type)}[])`;

export async function userNames(
  ctx: Reader,
  ids: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const rows = await ctx.tx
    .select({ id: users.id, displayName: users.displayName })
    .from(users)
    .where(anyOf(users.id, ids, 'uuid'));
  return new Map(rows.map((row) => [row.id, row.displayName]));
}

/**
 * Identifiers to the ids of issues the actor can see, deleted ones left out (they read as unknown,
 * like their chips). An identifier from before a team move counts, for an actor who can see the
 * team it came from too (ADR-0036), as `IssueRef` resolves it.
 */
async function issuesByIdentifier(
  ctx: Reader,
  identifiers: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const all = ctx.actor.kind === 'system';
  const groups = all ? null : sql.param([...visibleGroups(ctx.actor)]);
  const keyTeams = keyTeamLimit(ctx.actor);
  const limit = keyTeams === null ? null : sql.param([...keyTeams]);
  const parts = identifiers.map((identifier) => identifier.split('-'));
  const visibleIssue: SQL = sql`i.deleted_at IS NULL
    AND (${groups}::text[] IS NULL OR i.sync_groups && ${groups}::text[])
    AND (${limit}::uuid[] IS NULL OR i.team_id = ANY(${limit}::uuid[]))`;
  // Past the `integer` column a number matches nothing, and Postgres would fail on it.
  const numbers = parts.map(([, n]) => (Number(n) <= 2_147_483_647 ? Number(n) : 0));
  const { rows } = await ctx.tx.execute<{ identifier: string; id: string }>(sql`
    WITH wanted AS (
      SELECT * FROM unnest(
        ${sql.param([...identifiers])}::text[],
        ${sql.param(parts.map(([key]) => key))}::text[],
        ${sql.param(numbers)}::int[]
      ) AS w(identifier, key, number)
    )
    SELECT w.identifier, i.id
      FROM wanted w
      JOIN teams t ON t.key = w.key
      JOIN issues i ON i.team_id = t.id AND i.number = w.number
     WHERE ${visibleIssue}
    UNION
    SELECT w.identifier, i.id
      FROM wanted w
      JOIN issue_identifier_aliases a ON a.identifier = w.identifier
      JOIN teams ft ON ft.id = a.from_team_id
      JOIN issues i ON i.id = a.issue_id
     WHERE ${visibleIssue}
       AND (${groups}::text[] IS NULL OR NOT ft.private
            OR ('team:' || ft.id::text) = ANY(${groups}::text[]))
       AND (${limit}::uuid[] IS NULL OR ft.id = ANY(${limit}::uuid[]))`);
  return new Map(rows.map((row) => [row.identifier, row.id]));
}

export function linkLookup(ctx: Reader): LinkLookup {
  return {
    async users(names) {
      const rows = await ctx.tx
        .select({ id: users.id, displayName: users.displayName })
        .from(users)
        .where(and(eq(users.active, true), anyOf(sql`lower(${users.displayName})`, names, 'text')));
      return new Map(rows.map((row) => [row.displayName.toLowerCase(), row.id]));
    },
    issues: (identifiers) => issuesByIdentifier(ctx, identifiers),
  };
}

/**
 * The labels of every mention in `docs` as the actor may see them, for Markdown outputs (§5).
 * Anything missing here gets the fallback: invisible, deleted and made-up ids alike. Documents
 * don't exist yet (PLAN-041 S5), so a document mention never has a label.
 */
export async function mentionLabels(
  ctx: Reader,
  docs: readonly DocNodeJSON[],
): Promise<MentionLabel> {
  const mentions = docs.flatMap(docMentions);
  const idsOf = (kind: string) => [
    ...new Set(mentions.filter((m) => m.kind === kind).map((m) => m.id)),
  ];
  const labels = new Map<string, string>();
  const put = (kind: 'user' | 'issue' | 'project', id: string, label: string) =>
    labels.set(mentionHref({ kind, id }), label);

  const userIds = idsOf('user');
  if (userIds.length > 0) {
    for (const [id, name] of await userNames(ctx, userIds)) put('user', id, `@${name}`);
  }

  const issueIds = idsOf('issue');
  if (issueIds.length > 0) {
    const rows = await ctx.tx
      .select({ id: issues.id, key: teams.key, number: issues.number })
      .from(issues)
      .innerJoin(teams, eq(teams.id, issues.teamId))
      .where(
        and(
          anyOf(issues.id, issueIds, 'uuid'),
          isNull(issues.deletedAt),
          visibleTo(ctx.actor, issues.syncGroups, issues.teamId),
        ),
      );
    for (const row of rows) put('issue', row.id, issueIdentifier(row.key, row.number ?? 0));
  }

  const projectIds = idsOf('project');
  if (projectIds.length > 0) {
    // A limited key reaches a project through one of its teams (ADR-0038).
    const keyTeams = ctx.actor.kind === 'system' ? null : keyTeamLimit(ctx.actor);
    const rows = await ctx.tx
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(
        and(
          anyOf(projects.id, projectIds, 'uuid'),
          isNull(projects.deletedAt),
          visibleTo(ctx.actor, projects.syncGroups, null),
          keyTeams === null
            ? undefined
            : inArray(
                projects.id,
                ctx.tx
                  .select({ id: projectTeams.projectId })
                  .from(projectTeams)
                  .where(inArray(projectTeams.teamId, [...keyTeams])),
              ),
        ),
      );
    for (const row of rows) put('project', row.id, row.name);
  }

  return (mention) => labels.get(mentionHref(mention));
}
