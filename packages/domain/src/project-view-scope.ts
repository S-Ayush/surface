/**
 * The scope check of a project view's `filters` (SPEC-034 §5, AC-4, E-5). A project view names
 * teams and users only (lead, member, creator, team); its display holds no ids. The two steps are
 * `view-scope.ts`'s own (`scopeProblemsOf`), so a project view answers exactly like an issue view:
 * a value the actor can't see and an unknown one look the same, and a shared view can't name a
 * private team its scope can't see.
 */
import type { Filter } from './filter/index.js';
import { isUuid } from './refs.js';
import {
  scopeProblemsOf,
  scopeRefResolves,
  type ViewScope,
  type ViewScopeLookups,
  type ViewScopeProblem,
  type ViewScopeRef,
} from './view-scope.js';

const PROJECT_REF_KIND = {
  team: 'team',
  lead: 'user',
  member: 'user',
  creator: 'user',
} as const;

type ProjectRefField = keyof typeof PROJECT_REF_KIND;

const isProjectRefField = (field: string): field is ProjectRefField =>
  Object.hasOwn(PROJECT_REF_KIND, field);

type Condition = Extract<Filter, { field: string }>;
const isCondition = (node: Filter): node is Condition => 'field' in node;

/** The values of a condition that can hold an id; `exists` holds a flag. */
function valuesOf(node: Condition): readonly { raw: unknown; segment: string }[] {
  if (node.op === 'exists') return [];
  if (Array.isArray(node.value)) {
    return node.value.map((raw, i) => ({ raw, segment: `.value[${i}]` }));
  }
  return [{ raw: node.value, segment: '.value' }];
}

/** Every id of a project filter, with the path of its value, in document order. */
export function projectViewScopeReferences(filters: Filter | null | undefined): ViewScopeRef[] {
  const refs: ViewScopeRef[] = [];
  if (filters === null || filters === undefined) return refs;
  // Iterative, so a tree nobody validated can't overflow the stack.
  const stack: { node: Filter; path: string }[] = [{ node: filters, path: 'filters' }];
  while (stack.length > 0) {
    const item = stack.pop();
    if (item === undefined) break;
    const { node, path } = item;
    if (isCondition(node)) {
      if (!isProjectRefField(node.field)) continue;
      const kind = PROJECT_REF_KIND[node.field];
      for (const { raw, segment } of valuesOf(node)) {
        if (raw === 'me') continue;
        refs.push(
          typeof raw === 'string' && isUuid(raw)
            ? { kind, id: raw.toLowerCase(), path: path + segment }
            : { kind: 'unknown', path: path + segment },
        );
      }
      continue;
    }
    const key = 'and' in node ? 'and' : 'or';
    const children = 'and' in node ? node.and : node.or;
    if (!Array.isArray(children)) continue;
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      if (child !== undefined) stack.push({ node: child, path: `${path}.${key}[${i}]` });
    }
  }
  return refs;
}

/** The problems of a project view's filter for a scope, in document order; empty when it passes. */
export function projectViewScopeProblems(
  filters: Filter | null | undefined,
  scope: ViewScope,
  lookups: ViewScopeLookups,
): ViewScopeProblem[] {
  return scopeProblemsOf(projectViewScopeReferences(filters), scope, lookups);
}

/**
 * Drops the ids the actor can't resolve, at every depth (SPEC-034 E-5: the scope cleanup after a
 * team turns private). A condition left with no value keeps `[]` and is listed in `emptyConditions`.
 * Never mutates its input; the filter must already pass `FilterSchema`.
 */
export function dropUnresolvableProjectFilter(
  filters: Filter,
  lookups: ViewScopeLookups,
): { readonly filters: Filter; readonly removed: number; readonly emptyConditions: string[] } {
  let removed = 0;
  const emptyConditions: string[] = [];
  const clean = (node: Filter, path: string): Filter => {
    if (!isCondition(node)) {
      if ('and' in node) return { and: node.and.map((c, i) => clean(c, `${path}.and[${i}]`)) };
      return { or: node.or.map((c, i) => clean(c, `${path}.or[${i}]`)) };
    }
    if (!isProjectRefField(node.field) || node.op === 'exists') return node;
    const kind = PROJECT_REF_KIND[node.field];
    const ok = (raw: unknown): boolean =>
      raw === 'me' ||
      (typeof raw === 'string' &&
        isUuid(raw) &&
        scopeRefResolves({ kind, id: raw.toLowerCase(), path }, lookups));
    if (Array.isArray(node.value)) {
      const kept = node.value.filter(ok);
      if (kept.length === node.value.length) return node;
      removed += node.value.length - kept.length;
      if (kept.length === 0) emptyConditions.push(path);
      return { ...node, value: kept };
    }
    if (!ok(node.value)) emptyConditions.push(path);
    return node;
  };
  return { filters: clean(filters, 'filters'), removed, emptyConditions };
}
