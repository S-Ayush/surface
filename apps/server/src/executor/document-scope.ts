/**
 * API-key narrowing of the things that live in a workspace, a team or a project (SPEC-043 §5.3):
 * documents, links, and the files documents own. Sync groups alone can't narrow a key, since a
 * public team's and a public project's rows are in `workspace`. One definition, so the file
 * route, the reference lookups and the document handlers agree.
 */
import { sql, type SQL } from 'drizzle-orm';

/**
 * Rows a key limited to `keyTeamIds` reaches: a team row of one of them, a project row whose
 * project one of them takes part in, and a workspace row (read only: writes are refused by
 * `p.allTeamsKey`). Undefined when the reader isn't narrowed. `teamId` and `projectId` are the
 * row's columns, ours and never input.
 */
export function withinKeyTeams(
  teamId: SQL,
  projectId: SQL,
  keyTeamIds: readonly string[] | null,
): SQL | undefined {
  if (keyTeamIds === null) return undefined;
  const teams = sql`${sql.param([...keyTeamIds])}::uuid[]`;
  return sql`((${teamId} IS NULL AND ${projectId} IS NULL)
              OR ${teamId} = ANY(${teams})
              OR EXISTS (SELECT 1 FROM project_teams kt
                          WHERE kt.project_id = ${projectId} AND kt.team_id = ANY(${teams})))`;
}
