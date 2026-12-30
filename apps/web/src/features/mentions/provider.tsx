// The `@` list's candidates and the editor's chips (SPEC-041 §7), over what the replica holds.
import { issueIdentifier, parseIdentifierQuery, type MentionRef } from '@surface/domain';
import { Issue, Project, Team, TeamMembership, User } from '@surface/domain/model';
import type { MentionCandidate, MentionProvider } from '@surface/editor';
import type { ReadonlyPool } from '@surface/sync-client';
import type { SearchService } from '../../search/service.js';
import { MentionChip } from './MentionChip.js';
import type { MentionResolver } from './resolver.js';

/** What is being written, which decides who may be offered. */
export interface MentionScope {
  readonly issueId?: string;
  readonly teamId?: string;
  readonly projectId?: string;
  /** Written in a dialog over the page: a click must not move that page (SPEC-041 §7). */
  readonly stayOnPage?: boolean;
}

export interface ProviderDeps {
  readonly pool: ReadonlyPool;
  readonly resolver: Pick<MentionResolver, 'view'>;
  /** Null until the search index exists. */
  readonly search: () => Pick<SearchService, 'query'> | null;
  /** Goes to an address of this app, here or in a new tab. */
  readonly go: (href: string, newTab: boolean) => void;
}

const PER_KIND = 5;

const byText = (a: string, b: string) => a.localeCompare(b);

/** The team whose members are the only people to offer, when what is written is private. */
function privateTeamOf(pool: ReadonlyPool, scope: MentionScope): string | undefined {
  const teamId =
    scope.teamId ??
    (scope.issueId === undefined ? undefined : pool.get(Issue, scope.issueId)?.teamId) ??
    (scope.projectId === undefined ? undefined : pool.get(Project, scope.projectId)?.leadTeamId);
  if (teamId === undefined) return undefined;
  return pool.get(Team, teamId)?.private === true ? teamId : undefined;
}

/** Active people matching by display name first, then by name. */
function people(pool: ReadonlyPool, query: string, scope: MentionScope): MentionCandidate[] {
  const team = privateTeamOf(pool, scope);
  const members =
    team === undefined
      ? undefined
      : new Set(pool.findBy(TeamMembership, 'teamId', team).map((row) => row.userId));
  const q = query.toLowerCase();
  const rank = (name: string) => {
    const text = name.toLowerCase();
    if (text.startsWith(q)) return 0;
    return text.includes(q) ? 1 : undefined;
  };
  return pool
    .all(User)
    .filter((user) => user.active && (members === undefined || members.has(user.id)))
    .flatMap((user) => {
      const own = rank(user.displayName);
      const full = rank(user.name);
      const score = own ?? (full === undefined ? undefined : full + 2);
      return score === undefined ? [] : [{ user, score }];
    })
    .sort((a, b) => a.score - b.score || byText(a.user.displayName, b.user.displayName))
    .map(({ user }) => ({
      kind: 'user' as const,
      id: user.id,
      label: user.displayName,
      detail: user.name,
    }));
}

function projects(pool: ReadonlyPool, query: string): MentionCandidate[] {
  const q = query.toLowerCase();
  return pool
    .all(Project)
    .filter((project) => project.deletedAt === null && project.name.toLowerCase().includes(q))
    .sort(
      (a, b) =>
        Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)) ||
        byText(a.name, b.name),
    )
    .map((project) => ({ kind: 'project', id: project.id, label: project.name }));
}

/** Ranked as `Mod+K` ranks them: the same index answers. */
async function issues(deps: ProviderDeps, query: string): Promise<MentionCandidate[]> {
  const service = deps.search();
  if (service === null) return [];
  const result = await service.query(query, { limits: { issue: PER_KIND } });
  return result.matches.issue.flatMap(({ id }) => {
    const issue = deps.pool.get(Issue, id);
    if (issue === undefined || issue.deletedAt !== null || issue.number === null) return [];
    const team = deps.pool.get(Team, issue.teamId);
    if (team === undefined) return [];
    return [
      {
        kind: 'issue' as const,
        id,
        label: issue.title,
        detail: issueIdentifier(team.key, issue.number),
      },
    ];
  });
}

export function mentionProvider(deps: ProviderDeps, scope: MentionScope): MentionProvider {
  const { pool, resolver } = deps;
  return {
    search: (query) => {
      if (query === '') return people(pool, query, scope);
      return issues(deps, query).then((found) => [
        ...people(pool, query, scope),
        ...found,
        ...projects(pool, query),
      ]);
    },
    resolve: (mention: MentionRef) => {
      const view = resolver.view(mention);
      return view.state === 'inaccessible' ? null : { label: view.label };
    },
    findIssue: (identifier) => {
      const wanted = parseIdentifierQuery(identifier);
      if (wanted === null) return null;
      const team = pool.all(Team).find((t) => t.key === wanted.key.toUpperCase());
      if (team === undefined) return null;
      const issue = pool
        .findBy(Issue, 'teamId', team.id)
        .find((row) => row.number === wanted.number && row.deletedAt === null);
      return issue?.id ?? null;
    },
    render: (mention) => <MentionChip mention={mention} linked={false} />,
    open: (mention, { newTab }) => {
      const view = resolver.view(mention);
      if (!('href' in view) || (scope.stayOnPage === true && !newTab)) return false;
      deps.go(view.href, newTab);
      return true;
    },
  };
}
