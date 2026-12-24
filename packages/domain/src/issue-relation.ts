/**
 * Issue relation rules (SPEC-030 §4.2, §5.1; ADR-0035). Pure, shared by the client and the server.
 *
 * "A blocks B" is one row with source A; "blocked by" is the same row read from B. `related` is
 * symmetric and stored with `sourceId < targetId`.
 */
import { teamGroup } from './permissions.js';
import { CLOSED_CATEGORIES, type StatusCategory } from './status-category.js';

export const RELATION_TYPES = ['blocks', 'related', 'duplicate'] as const;
export type RelationType = (typeof RELATION_TYPES)[number];

export const RELATION_MESSAGES = {
  self: "An issue can't be related to itself. Pick another issue",
  /** SPEC-030 D3. */
  twoPrivateTeams:
    "Issues from two different private teams can't be linked. Pick an issue from this team or a public team",
} as const;

export interface RelationEnds {
  readonly sourceId: string;
  readonly targetId: string;
}

/**
 * The stored direction of a relation: `related` with the smaller id first, the other types as
 * given. Ids are compared lower-cased, which is the order Postgres compares uuids in.
 */
export function normalizeRelation(
  type: RelationType,
  sourceId: string,
  targetId: string,
): RelationEnds {
  const source = sourceId.toLowerCase();
  const target = targetId.toLowerCase();
  return type === 'related' && target < source
    ? { sourceId: target, targetId: source }
    : { sourceId: source, targetId: target };
}

/** A team as the group rules read it. */
export interface RelationTeam {
  readonly id: string;
  readonly private: boolean;
}

/**
 * The sync groups of a relation row (SPEC-030 §5.1), or undefined when the relation is refused
 * (two different private teams).
 */
export function relationSyncGroups(
  source: RelationTeam,
  target: RelationTeam,
): readonly string[] | undefined {
  if (source.id === target.id) return [teamGroup(source.id)];
  if (source.private && target.private) return undefined;
  if (source.private) return [teamGroup(source.id)];
  if (target.private) return [teamGroup(target.id)];
  return [teamGroup(source.id), teamGroup(target.id)];
}

/**
 * On which of the two issues a `relation_added` or `relation_removed` history entry is written
 * (SPEC-030 §5.1): only where the issue's whole audience can see the other issue. Both false
 * for a refused relation.
 */
export function relationHistorySides(
  source: RelationTeam,
  target: RelationTeam,
): { readonly source: boolean; readonly target: boolean } {
  if (source.id === target.id) return { source: true, target: true };
  if (source.private && target.private) return { source: false, target: false };
  if (source.private) return { source: true, target: false };
  if (target.private) return { source: false, target: true };
  return { source: true, target: true };
}

/** `sourceOpen` of a relation whose source issue is in this state (SPEC-030 §4.2). */
export function isSourceOpen(issue: {
  readonly category: StatusCategory;
  readonly archivedAt: unknown;
  readonly deletedAt: unknown;
}): boolean {
  return (
    !CLOSED_CATEGORIES.has(issue.category) &&
    (issue.archivedAt === null || issue.archivedAt === undefined) &&
    (issue.deletedAt === null || issue.deletedAt === undefined)
  );
}

/** What `isBlocked` reads of a relation row. */
export interface BlockingRelation {
  readonly type: RelationType;
  readonly targetId: string;
  readonly sourceOpen: boolean;
}

const blocks = (relation: BlockingRelation): boolean =>
  relation.type === 'blocks' && relation.sourceOpen;

/**
 * Whether `issueId` is blocked: at least one of `relations` (the rows the viewer can see) is a
 * `blocks` row with this target and an open source. The one definition the indicator and the
 * filter share (SPEC-030 §4.2, AC-10).
 */
export function isBlocked(issueId: string, relations: Iterable<BlockingRelation>): boolean {
  for (const relation of relations) {
    if (relation.targetId === issueId && blocks(relation)) return true;
  }
  return false;
}

/** Every blocked issue of `relations`, in one pass: a list indexes once, not per row (§10). */
export function blockedIssueIds(relations: Iterable<BlockingRelation>): Set<string> {
  const ids = new Set<string>();
  for (const relation of relations) if (blocks(relation)) ids.add(relation.targetId);
  return ids;
}

/**
 * For each blocked issue, the ids of the open issues that block it, in one pass over `relations`:
 * the same rows `blockedIssueIds` reads, so an issue is a key here exactly when it is in that set.
 * The blocked icon's tooltip names them (SPEC-030 §4.2).
 */
export function openBlockerIds(
  relations: Iterable<BlockingRelation & { readonly sourceId: string }>,
): Map<string, string[]> {
  const byTarget = new Map<string, string[]>();
  for (const relation of relations) {
    if (!blocks(relation)) continue;
    const list = byTarget.get(relation.targetId);
    if (list === undefined) byTarget.set(relation.targetId, [relation.sourceId]);
    else list.push(relation.sourceId);
  }
  return byTarget;
}

/**
 * The final canonical issue when marking something a duplicate of `targetId` (SPEC-030 §4.2: a
 * duplicate of a duplicate is rewritten). `canonicalOf` gives the target of an issue's own
 * `duplicate` row. A loop in the data ends at the first repeated id.
 */
export function finalCanonicalId(
  targetId: string,
  canonicalOf: (issueId: string) => string | undefined,
): string {
  const seen = new Set<string>();
  let current = targetId;
  while (!seen.has(current)) {
    seen.add(current);
    const next = canonicalOf(current);
    if (next === undefined || seen.has(next)) break;
    current = next;
  }
  return current;
}
