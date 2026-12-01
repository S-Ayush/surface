/**
 * Where an operation's input holds references, and in which order to resolve them
 * (SPEC-003 §4: scoped refs after their scope). Read from the input's JSON Schema, where every
 * reference type carries `x-surface-ref`, and cached per operation.
 */
import {
  isRefMode,
  isRefType,
  SURFACE_REF_ALLOW_DETACHED_KEY,
  SURFACE_REF_ALLOW_INACTIVE_KEY,
  SURFACE_REF_KEY,
  SURFACE_REF_MODE_KEY,
  SURFACE_REF_SCOPE_KEY,
  type RefMode,
  type RefType,
} from '@surface/domain';
import { toJsonSchema, type AnyOperation, type JsonSchema } from '@surface/operations';

/** Reference types that are always resolved within a team. */
const TEAM_SCOPED: ReadonlySet<RefType> = new Set(['StatusRef', 'CycleRef']);
/** Reference types that use a team scope when the input has one (LabelRef: team, then workspace). */
const OPTIONALLY_SCOPED: ReadonlySet<RefType> = new Set(['LabelRef']);
/** What a scope field may be: a team, or an issue whose team is the scope (PLAN-011 S4). */
const SCOPE_TYPES: ReadonlySet<RefType> = new Set(['TeamRef', 'IssueRef']);

export interface RefLocation {
  /** Field path in the parsed input, like `['owner', 'team']`. */
  readonly path: readonly string[];
  /** Dot-joined path; the key in `ResolvedRefs`. */
  readonly key: string;
  readonly type: RefType;
  /** An array of references (`labels: LabelRef[]`). */
  readonly many: boolean;
  /** Key of the `TeamRef` (or `IssueRef`: its team) location this reference resolves within. */
  readonly scope?: string;
  /** The scope's reference type: `TeamRef`, or `IssueRef` for the issue's team. */
  readonly scopeType?: RefType;
  /** `UserRef` only: deactivated users resolve too. */
  readonly allowInactive: boolean;
  /** `FileRef` only: a detached attachment file of a visible issue resolves too (SPEC-014 D28). */
  readonly allowDetached: boolean;
  /** Set only for a lenient reference (`x-surface-ref-mode`, SPEC-003 §4). Absent: unresolved fails. */
  readonly mode?: RefMode;
}

/** A definition bug, found the first time the operation runs (and in its tests). */
export class RefPlanError extends Error {
  override readonly name = 'RefPlanError';
}

const cache = new WeakMap<AnyOperation, readonly RefLocation[]>();

/** Reference locations of `def.input`, with every scope before the references that use it. */
export function refPlan(def: AnyOperation): readonly RefLocation[] {
  let plan = cache.get(def);
  if (!plan) {
    plan = buildPlan(def.name, toJsonSchema(def.input, 'input'));
    cache.set(def, plan);
  }
  return plan;
}

interface Found {
  path: string[];
  type: RefType;
  many: boolean;
  scopeField?: string;
  allowInactive: boolean;
  allowDetached: boolean;
  mode?: RefMode;
}

export function buildPlan(opName: string, root: JsonSchema): readonly RefLocation[] {
  const found: Found[] = [];
  const consumed = new Set<JsonSchema>();
  collect(root, [], found, consumed, opName);
  assertAllConsumed(root, consumed, opName);

  const byKey = new Map(found.map((f) => [f.path.join('.'), f]));
  const locations = found.map((f): RefLocation => {
    const key = f.path.join('.');
    const base = {
      path: f.path,
      key,
      type: f.type,
      many: f.many,
      allowInactive: f.allowInactive,
      allowDetached: f.allowDetached,
      ...(f.mode !== undefined ? { mode: f.mode } : {}),
    };
    if (!f.scopeField) return base;

    const scope = byKey.get(f.scopeField);
    if (!scope) {
      if (OPTIONALLY_SCOPED.has(f.type)) return base;
      throw new RefPlanError(
        `${opName}: ${key} is a ${f.type}, which needs a TeamRef field "${f.scopeField}" in the input. Add it, or point the scope elsewhere with scopedTo().`,
      );
    }
    // An IssueRef scope means the issue's team (SPEC-003 §4: "the issue's or target team").
    if (!SCOPE_TYPES.has(scope.type) || scope.many) {
      throw new RefPlanError(
        `${opName}: ${key} is scoped to "${f.scopeField}", which must be a single TeamRef or IssueRef.`,
      );
    }
    return { ...base, scope: f.scopeField, scopeType: scope.type };
  });

  // A lenient reference that another reference resolves within would leave that one unscoped
  // (it would widen to workspace labels or fail differently), so no reference may take one as scope.
  for (const location of locations) {
    const scope = location.scope === undefined ? undefined : byKey.get(location.scope);
    if (scope?.mode !== undefined) {
      throw new RefPlanError(
        `${opName}: ${location.key} is scoped to "${location.scope}", which is ${scope.mode}. A lenient reference can't be a scope.`,
      );
    }
  }

  // Scopes are unscoped TeamRefs, so one pass ordering unscoped first is a valid topological order.
  return [...locations.filter((l) => !l.scope), ...locations.filter((l) => l.scope)];
}

function collect(
  node: JsonSchema,
  path: string[],
  out: Found[],
  consumed: Set<JsonSchema>,
  opName: string,
): void {
  const properties = node.type === 'object' ? node.properties : undefined;
  if (!properties) return;

  for (const [field, child] of Object.entries(properties)) {
    if (!isSchema(child)) continue;
    const here = [...path, field];
    const refNode = refNodeOf(child);
    if (refNode) {
      consume(child, consumed);
      out.push(found(refNode, here, false));
      continue;
    }
    const inner = nonNull(child);
    if (inner.type === 'array' && isSchema(inner.items)) {
      const itemRef = refNodeOf(inner.items);
      if (itemRef) {
        consume(inner.items, consumed);
        out.push(found(itemRef, here, true));
      }
      // Refs inside arrays of objects are left unconsumed, so assertAllConsumed reports them.
      continue;
    }
    if (inner.type === 'object') {
      collect(inner, here, out, consumed, opName);
      continue;
    }
    // A union with a reference in one of its branches (`scope: 'workspace' | {team: TeamRef}`,
    // SPEC-021 §6). Clarification of 2026-12-01, not a user decision: the plan reads each location
    // at its path whichever branch the input took, so every branch must be one the planner can
    // prove leaves that path empty (`valueAt` finds nothing in a string, a number or another
    // object). Anything it can't prove is refused when the plan is built. A union with no
    // reference in any branch is left alone, as on `main`.
    const branches = inner.anyOf ?? inner.oneOf;
    if (Array.isArray(branches) && branches.some(hasReference)) {
      // Every branch, schema or not: JSON Schema `true` accepts anything and `false` nothing, and
      // neither is a shape the planner can prove, so a branch that isn't a schema object is refused.
      assertProvablySafeUnion(branches, here, opName);
      const objects = branches.filter(isSchema).filter((b) => b.type === 'object');
      assertNoSharedReference(objects, here, opName);
      for (const branch of objects) collect(branch, here, out, consumed, opName);
    }
  }
}

/** Keywords a safe branch may carry: its shape, and annotations or checks on a simple value. */
const SAFE_KEYWORDS: ReadonlySet<string> = new Set([
  'type',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'enum',
  'const',
  'format',
  'pattern',
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minItems',
  'maxItems',
  'uniqueItems',
  'description',
  'title',
  'default',
  'examples',
  'deprecated',
]);

const hasReference = (node: unknown): boolean =>
  JSON.stringify(node)?.includes(`"${SURFACE_REF_KEY}"`) === true;

const SIMPLE_TYPES: ReadonlySet<unknown> = new Set([
  'string',
  'number',
  'integer',
  'boolean',
  'null',
  'array',
]);
const isSimpleValue = (value: unknown): boolean =>
  value === null || ['string', 'number', 'boolean'].includes(typeof value);

/**
 * Whether the branch can be proved to leave every path below the union's own path empty: a simple
 * value (an enum or const only of simple values), or a plain object that takes no unknown key.
 * The input is parsed before the plan is read, and Zod's `object` drops unknown keys, so an object
 * with no `additionalProperties` (or `false`) can't carry another branch's field name at any depth
 * (nested objects sit under their own field name, which the shared-name check covers).
 */
function isProvablySafe(branch: JsonSchema): boolean {
  // An allow-list: a keyword the planner doesn't know (`not`, `$ref`, `allOf`, `anyOf`, `if`,
  // `propertyNames`, `patternProperties`, `unevaluatedProperties`, ...) refuses the branch.
  if (!Object.keys(branch).every((key) => SAFE_KEYWORDS.has(key) || key.startsWith('x-surface'))) {
    return false;
  }
  if (branch.type === 'object') {
    return (
      (branch.additionalProperties === undefined || branch.additionalProperties === false) &&
      branch.patternProperties === undefined &&
      branch.propertyNames === undefined &&
      branch.enum === undefined &&
      branch.const === undefined
    );
  }
  if (typeof branch.type !== 'string' || !SIMPLE_TYPES.has(branch.type)) return false;
  if (
    branch.enum !== undefined &&
    !(Array.isArray(branch.enum) && branch.enum.every(isSimpleValue))
  ) {
    return false;
  }
  return branch.const === undefined || isSimpleValue(branch.const);
}

function assertProvablySafeUnion(branches: readonly unknown[], at: string[], opName: string): void {
  if (branches.every((b) => isSchema(b) && isProvablySafe(b))) return;
  throw new RefPlanError(
    `${opName}: ${at.join('.')} is a union with a reference in one branch, and another branch can't be proved to leave that reference's path empty. Allow only simple values (strings, numbers, booleans, null, arrays, enums of those) and plain objects with no extra keys.`,
  );
}

/**
 * Two object branches of one union may not share a property name when it is a reference in either:
 * the plan reads each location at its path whichever branch the input took, so a value of the
 * chosen branch would also be resolved as the other branch's reference type (a valid value
 * refused as `NOT_FOUND`, or a plain string looked up as a team). Refused when the plan is built,
 * so the shape never runs.
 */
function assertNoSharedReference(branches: JsonSchema[], at: string[], opName: string): void {
  const seen = new Map<string, boolean>();
  for (const branch of branches) {
    for (const [name, child] of Object.entries(branch.properties ?? {})) {
      const isRef = JSON.stringify(child).includes(`"${SURFACE_REF_KEY}"`);
      const before = seen.get(name);
      if (before !== undefined && (before || isRef)) {
        throw new RefPlanError(
          `${opName}: ${[...at, name].join('.')} is a reference in one branch of a union and also a property of another. Give the branches different field names.`,
        );
      }
      seen.set(name, isRef);
    }
  }
}

/** Marks a reference field's whole subtree (wrappers, nullable branches) as handled. */
function consume(node: unknown, consumed: Set<JsonSchema>): void {
  if (Array.isArray(node)) {
    for (const item of node) consume(item, consumed);
  } else if (isSchema(node)) {
    consumed.add(node);
    for (const value of Object.values(node)) consume(value, consumed);
  }
}

function found(node: JsonSchema, path: string[], many: boolean): Found {
  const type = node[SURFACE_REF_KEY];
  if (!isRefType(type)) throw new RefPlanError(`Unknown reference type ${String(type)}`);
  const declared = node[SURFACE_REF_SCOPE_KEY];
  const scopeField =
    typeof declared === 'string' && (TEAM_SCOPED.has(type) || OPTIONALLY_SCOPED.has(type))
      ? declared
      : undefined;
  const mode = modeOf(node, path, many, declared !== undefined);
  return {
    path,
    type,
    many,
    scopeField,
    ...(mode !== undefined ? { mode } : {}),
    allowInactive: node[SURFACE_REF_ALLOW_INACTIVE_KEY] === true,
    allowDetached: node[SURFACE_REF_ALLOW_DETACHED_KEY] === true,
  };
}

/**
 * The lenient mode of a reference, or `undefined`. Anything the resolver doesn't handle is a plan
 * error, so a new form (PLAN-022 S4) can't be declared before it is handled: an unknown value, a
 * list, or a scoped reference (the or-absent form is for single, unscoped references).
 */
function modeOf(
  node: JsonSchema,
  path: readonly string[],
  many: boolean,
  scoped: boolean,
): RefMode | undefined {
  const mode = node[SURFACE_REF_MODE_KEY];
  if (mode === undefined) return undefined;
  const where = path.join('.');
  if (!isRefMode(mode)) {
    throw new RefPlanError(
      `${where}: unknown reference mode ${JSON.stringify(mode)}. The resolver handles only the modes in REF_MODES.`,
    );
  }
  if (many) throw new RefPlanError(`${where}: ${mode} is for a single reference, not a list.`);
  if (scoped) throw new RefPlanError(`${where}: ${mode} is not supported on a scoped reference.`);
  return mode;
}

/** The node carrying the ref annotation: the field itself, or its non-null branch. */
function refNodeOf(node: JsonSchema): JsonSchema | undefined {
  if (node[SURFACE_REF_KEY] !== undefined) return node;
  const branches = node.anyOf ?? node.oneOf;
  if (!Array.isArray(branches)) return undefined;
  const nonNullBranches = branches.filter((b) => b.type !== 'null');
  const [only] = nonNullBranches;
  return nonNullBranches.length === 1 && only?.[SURFACE_REF_KEY] !== undefined ? only : undefined;
}

function nonNull(node: JsonSchema): JsonSchema {
  const branches = node.anyOf ?? node.oneOf;
  if (!Array.isArray(branches)) return node;
  const rest = branches.filter((b) => b.type !== 'null');
  const [only] = rest;
  return rest.length === 1 && only ? only : node;
}

/**
 * A reference the planner does not support (inside a union or an array of objects) would
 * reach the handler unresolved and unchecked for visibility, so it fails loudly instead.
 */
function assertAllConsumed(root: JsonSchema, consumed: Set<JsonSchema>, opName: string): void {
  const visit = (value: unknown, where: string): void => {
    if (Array.isArray(value)) {
      value.forEach((v, i) => visit(v, `${where}[${i}]`));
      return;
    }
    if (!isSchema(value)) return;
    const type = value[SURFACE_REF_KEY];
    if (value[SURFACE_REF_MODE_KEY] !== undefined && type === undefined) {
      throw new RefPlanError(
        `${opName}: ${SURFACE_REF_MODE_KEY} at ${where} is not on a reference type. Put it on the reference itself.`,
      );
    }
    if (type !== undefined && !consumed.has(value)) {
      throw new RefPlanError(
        `${opName}: a ${isRefType(type) ? type : 'reference'} at ${where} is in a position the resolver does not support (a union or an array of objects). Use a top-level, nested-object or array-of-references field.`,
      );
    }
    for (const [k, v] of Object.entries(value)) visit(v, `${where}/${k}`);
  };
  visit(root, '#');
}

function isSchema(value: unknown): value is JsonSchema {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
