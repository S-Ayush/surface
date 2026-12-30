/**
 * Registry lint (SPEC-003 §11): the rules every operation must pass before it ships.
 * `pnpm registry:lint` prints the problems, and a unit test fails the build on any. Running the
 * examples against the seed fixture (the other half of rule 2) is a server contract test.
 *
 * Not exported from the package index: only the scripts and tests use it.
 */
import { SURFACE_REF_KEY, SURFACE_REF_MODE_KEY, type RefMode } from '@surface/domain';
import { z } from 'zod';
import { isPublicOperation } from './catalog.js';
import { definitionChecks, type AnyOperation } from './define.js';
import { connectionOf, listInput } from './list.js';
import { toCompactSchema, toJsonSchema, type CompactField, type JsonSchema } from './schema.js';

// Rule 9 is M2's (SPEC-003 §11): lenient references only where listed (PLAN-020 S7) and `inverse`
// only on `UNDOABLE_OPERATIONS` (PLAN-022 S20). Rule 10 is SPEC-060 §5.2's.
export type LintRule = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;

export const LINT_RULES: Readonly<Record<LintRule, string>> = {
  1: 'required fields',
  2: 'examples validate',
  3: 'optimistic for web mutations',
  4: 'reference types for foreign entities',
  5: 'destructive deletes and removals',
  6: 'list conventions',
  7: 'naming and summary',
  8: 'no breaking changes',
  9: 'lenient references and inverses only where listed',
  10: 'secret output is session-only',
};

export interface LintProblem {
  readonly rule: LintRule;
  readonly operation: string;
  readonly message: string;
}

const MIN_BOUNDS = ['minimum', 'exclusiveMinimum', 'minLength', 'minItems'] as const;
const MAX_BOUNDS = ['maximum', 'exclusiveMaximum', 'maxLength', 'maxItems'] as const;
type Bound = (typeof MIN_BOUNDS)[number] | (typeof MAX_BOUNDS)[number];

/**
 * One field of a snapshot schema: what a breaking-change check compares. Paths are dot-paths
 * from the root (`$`); an array's items are `path[]`, so their nullability is a field of its own.
 */
export interface SnapshotField {
  /** JSON type or reference type, with `|null` when nullable: `string|null`, `array`, `TeamRef`. */
  readonly type: string;
  readonly required?: true;
  readonly enum?: readonly unknown[];
  readonly format?: string;
  /** Inputs only: limits a value must meet. */
  readonly bounds?: Readonly<Partial<Record<Bound, number>>>;
  /** Inputs only, and only without a format (a format implies its pattern). */
  readonly pattern?: string;
  /** Inputs only: the object rejects keys it doesn't name. */
  readonly closed?: true;
}

export interface SnapshotEntry {
  readonly kind: AnyOperation['kind'];
  readonly deprecated?: { readonly since: string; readonly replacedBy: string };
  readonly input: Readonly<Record<string, SnapshotField>>;
  readonly output: Readonly<Record<string, SnapshotField>>;
}

/** The released public catalog, committed as `catalog.snapshot.json` (rule 8). */
export interface CatalogSnapshot {
  readonly operations: Readonly<Record<string, SnapshotEntry>>;
}

const SnapshotFieldSchema = z.strictObject({
  type: z.string(),
  required: z.literal(true).optional(),
  enum: z.array(z.unknown()).optional(),
  format: z.string().optional(),
  bounds: z.partialRecord(z.enum([...MIN_BOUNDS, ...MAX_BOUNDS]), z.number()).optional(),
  pattern: z.string().optional(),
  closed: z.literal(true).optional(),
});
const SnapshotSchema = z.strictObject({
  operations: z.record(
    z.string(),
    z.strictObject({
      kind: z.enum(['query', 'mutation']),
      deprecated: z.strictObject({ since: z.string(), replacedBy: z.string() }).optional(),
      input: z.record(z.string(), SnapshotFieldSchema),
      output: z.record(z.string(), SnapshotFieldSchema),
    }),
  ),
});

/** Parses a snapshot file's JSON; throws with the problem when it is malformed. */
export function parseSnapshot(json: unknown): CatalogSnapshot {
  const parsed = SnapshotSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error(`catalog.snapshot.json is malformed: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

/**
 * The snapshot of the public operations (internal and `systemOnly` ones are never released),
 * sorted by name.
 */
export function catalogSnapshot(operations: readonly AnyOperation[]): CatalogSnapshot {
  const entries = operations
    .filter(isPublicOperation)
    .map((op): [string, SnapshotEntry] => [op.name, snapshotEntry(op)])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return { operations: Object.fromEntries(entries) };
}

export interface LintOptions {
  /** The last released catalog; without one, rule 8 is skipped. */
  readonly snapshot?: CatalogSnapshot;
  /** Rule 9's list; tests pass fixtures. Defaults to `LENIENT_REF_OPERATIONS`. */
  readonly lenient?: readonly LenientRefEntry[];
  /** Rule 4's checked ids; tests pass fixtures. Defaults to `CHECKED_ID_OPERATIONS`. */
  readonly checked?: CheckedIds;
  /**
   * True when `operations` is the whole registry (`registry:lint`, the `ALL_OPERATIONS` test). Then
   * every entry of `CHECKED_ID_OPERATIONS` must name an operation in the list, and rule 9's default
   * `LENIENT_REF_OPERATIONS` is used whole. Otherwise (a test with a few operations) both default
   * lists are cut down to the operations passed in. A `checked` or `lenient` list a test passes is
   * used as it is.
   */
  readonly wholeRegistry?: boolean;
}

/** Rule 9's list for a lint run: the given one, the whole default, or the default cut to `operations`. */
function lenientEntries(
  operations: readonly AnyOperation[],
  options: LintOptions,
): readonly LenientRefEntry[] {
  if (options.lenient !== undefined) return options.lenient;
  if (options.wholeRegistry === true) return LENIENT_REF_OPERATIONS;
  const names = new Set(operations.map((op) => String(op.name)));
  return LENIENT_REF_OPERATIONS.filter((entry) => names.has(entry.operation));
}

/** Every problem with `operations`, in operation order, then rule order. */
export function lintOperations(
  operations: readonly AnyOperation[],
  options: LintOptions = {},
): LintProblem[] {
  const problems: LintProblem[] = [];
  const seen = new Set<string>();
  const checked =
    options.checked ??
    (options.wholeRegistry === true
      ? CHECKED_ID_OPERATIONS
      : Object.fromEntries(
          Object.entries(CHECKED_ID_OPERATIONS).filter(([name]) =>
            operations.some((op) => op.name === name),
          ),
        ));
  for (const op of operations) {
    const add = (rule: LintRule, message: string) =>
      problems.push({ rule, operation: String(op.name), message });
    for (const check of definitionChecks(op)) add(check.rule, check.message);
    if (seen.has(op.name)) add(7, 'name is used by another operation. Names must be unique');
    seen.add(op.name);

    requiredFields(op, add);
    examplesValidate(op, add);
    optimisticForUi(op, add);
    referenceTypes(op, add, checked);
    destructive(op, add);
    listConventions(op, add);
    secretOutputSessionOnly(op, add);
    inverseOnlyWhereListed(op, add);
  }
  if (options.wholeRegistry === true) {
    for (const name of UNDOABLE_OPERATIONS) {
      if (!operations.some((op) => op.name === name)) {
        problems.push({
          rule: 9,
          operation: name,
          message:
            'is in UNDOABLE_OPERATIONS but no operation has this name. Remove it, or add the operation',
        });
      }
    }
  }
  problems.push(...lenientRefProblems(operations, lenientEntries(operations, options)));
  problems.push(...checkedIdProblems(operations, checked));
  if (options.snapshot) problems.push(...breakingChanges(operations, options.snapshot));
  return problems.sort(
    (a, b) =>
      operationIndex(operations, a.operation) - operationIndex(operations, b.operation) ||
      a.rule - b.rule,
  );
}

// ---------------------------------------------------------------------------------------------
// Rules 1–6

type Add = (rule: LintRule, message: string) => void;

function requiredFields(op: AnyOperation, add: Add): void {
  const keywords: unknown = op.keywords;
  const phrases = Array.isArray(keywords)
    ? keywords.filter((k): k is string => typeof k === 'string' && k.trim() !== '')
    : [];
  if (new Set(phrases.map((k) => k.trim().toLowerCase())).size < 2) {
    add(1, 'keywords needs at least 2 different phrasings a user or AI might use');
  }
  const examples: unknown = op.examples;
  if (!Array.isArray(examples) || examples.length === 0) {
    add(1, 'examples needs at least 1 input, like { team: "ENG" }');
  }
  // Read as a property, not called: `this` doesn't matter here.
  if (typeof Reflect.get(op, 'permission') !== 'function') {
    add(1, 'permission is required, like (p) => p.admin()');
  }
}

function examplesValidate(op: AnyOperation, add: Add): void {
  const examples: unknown = op.examples;
  if (!Array.isArray(examples)) return;
  examples.forEach((example: unknown, i) => {
    const parsed = op.input.safeParse(example);
    if (parsed.success) return;
    const [issue] = parsed.error.issues;
    const where = issue && issue.path.length > 0 ? ` at ${issue.path.join('.')}` : '';
    add(2, `examples[${i}] does not match the input schema${where}: ${issue?.message ?? ''}`);
  });
}

/** SPEC-003 §3.1: mutations used in the UI declare `ui`, and client-dispatched ones need `optimistic`. */
function optimisticForUi(op: AnyOperation, add: Add): void {
  if (op.kind === 'mutation' && op.ui !== undefined && op.optimistic === undefined) {
    add(3, 'is used in the UI (it has ui) but has no optimistic(): add one (SPEC-003 §8)');
  }
}

/**
 * The only operations whose inputs may hold opaque ids (`opaqueIds`, SPEC-003 §3.1): ids the
 * server stores without resolving, so it never checks or reveals what they name. A draft's team,
 * issue and choices (SPEC-012 §4.3, D23). Adding one needs review and an ADR (ADR-0025).
 */
export const OPAQUE_ID_OPERATIONS: readonly string[] = [
  'draft.save',
  'draft.discard',
  // ADR-0042: the target of an entry may no longer exist.
  'audit.list',
];

/** Creating mutations not named `create*`, whose top-level `id` is the client's id of the new row. */
const OWN_ID_OPERATIONS: readonly string[] = ['favorite.add', 'recent.record'];

/** The bulk create, whose top-level `ids` are the client's ids of its new rows, one per title. */
const OWN_IDS_OPERATIONS: readonly string[] = ['issue.bulkCreate'];

/**
 * A raw uuid names another entity in a form people and AI can't type; reference types accept
 * keys, identifiers and "me" too (§4). Exempt: a `create*` op's own top-level `id` (a
 * client-generated id, E7), the same id of `favorite.add` and `recent.record` and the `ids` of
 * `issue.bulkCreate`, internal ops, which only tests call, and `systemOnly` ops, which only jobs
 * call (SPEC-003 §11).
 */
function referenceTypes(op: AnyOperation, add: Add, checked: CheckedIds): void {
  if (!isPublicOperation(op)) return;
  const ownId = OWN_IDS_OPERATIONS.includes(op.name)
    ? 'ids[]'
    : verbOf(op).startsWith('create') || OWN_ID_OPERATIONS.includes(op.name)
      ? 'id'
      : undefined;
  // ADR-0025: only reviewed operations may skip resolution. Listing one more is a decision.
  if (op.opaqueIds !== undefined && !OPAQUE_ID_OPERATIONS.includes(op.name)) {
    add(
      4,
      'has opaqueIds, which only the operations in OPAQUE_ID_OPERATIONS may use. Use reference types, or record why in an ADR (ADR-0025)',
    );
    return;
  }
  const opaque = new Set(op.opaqueIds ?? []);
  const filtered = Object.hasOwn(FILTERED_ID_OPERATIONS, op.name)
    ? (FILTERED_ID_OPERATIONS[op.name] ?? [])
    : [];
  const listed = new Set([
    ...(Object.hasOwn(checked, op.name) ? (checked[op.name] ?? []) : []),
    ...filtered,
  ]);
  const paths = rawUuidPaths(toJsonSchema(op.input, 'input'));
  for (const path of filtered) {
    if (!paths.includes(path)) {
      add(4, `FILTERED_ID_OPERATIONS names ${path}, which is not a uuid in the input. Remove it`);
    }
  }
  for (const path of paths) {
    if (path === ownId || opaque.has(path) || listed.has(path)) continue;
    add(4, `input ${path} is a raw uuid. Use a reference type, like TeamRef or IssueRef (§4)`);
  }
  // SPEC-012 D23: the exemption names real uuid paths only, so a stale entry can't hide a new one.
  for (const path of opaque) {
    if (!paths.includes(path)) {
      add(4, `opaqueIds names ${path}, which is not a uuid in the input. Remove it`);
    }
  }
}

/**
 * ADR-0039: the operations whose handler filters raw ids by what the caller may see, so an
 * invisible id and an unknown one answer alike. Exact paths; anything more needs a new ADR.
 */
export const FILTERED_ID_OPERATIONS: Readonly<Record<string, readonly string[]>> = {
  'issue.lookup': ['issues[]'],
  'notification.list': ['notifications[]'],
  'notification.markRead': ['notifications[]'],
  'notification.snooze': ['notification'],
  'notification.delete': ['notifications[]'],
};

/**
 * ADR-0034 (the user's decision of 2026-12-01, "Add a checked exception"): the only operations
 * that may take a raw label group id, and the exact paths. A different exception from
 * `OPAQUE_ID_OPERATIONS`: an opaque id is never looked up, a checked id must **always** be checked
 * for visibility by the handler, and a missing, deleted and hidden group give one answer. The ADR
 * names four operations; each slice adds its own entry when it registers the operation
 * (`view.create` and `view.update` now, S8 `view.setDefaultDisplay`, S5 `viewPreference.set`).
 * Any other operation or path needs a new ADR.
 */
export const CHECKED_ID_ADR_OPERATIONS: readonly string[] = [
  'view.create',
  'view.update',
  'view.setDefaultDisplay',
  'viewPreference.set',
];
/** The two fields ADR-0034 allows, as the input path of a `display` field. */
export const CHECKED_ID_ADR_PATHS: readonly string[] = [
  'display.grouping.labelGroup',
  'display.subGrouping.labelGroup',
];

export type CheckedIds = Readonly<Record<string, readonly string[]>>;

/** The operations that hold a raw id today, with each exact path (kept in step with the handlers' checks). */
export const CHECKED_ID_OPERATIONS: CheckedIds = {
  'view.create': ['display.grouping.labelGroup', 'display.subGrouping.labelGroup'],
  'view.update': ['display.grouping.labelGroup', 'display.subGrouping.labelGroup'],
  'view.setDefaultDisplay': ['display.grouping.labelGroup', 'display.subGrouping.labelGroup'],
  'viewPreference.set': ['display.grouping.labelGroup', 'display.subGrouping.labelGroup'],
};

/**
 * Rule 4 for the checked ids (ADR-0034), both ways and pure so tests can feed fixtures: an entry
 * names an operation of the ADR's four that exists, lists only the ADR's two paths, and each path
 * is a raw uuid in that operation's input; a path can't also be an `opaqueIds` entry; and an
 * operation not listed can't use the exception (its raw ids are found by `referenceTypes`).
 */
export function checkedIdProblems(
  operations: readonly AnyOperation[],
  entries: CheckedIds,
): LintProblem[] {
  const problems: LintProblem[] = [];
  const add = (operation: string, message: string) =>
    problems.push({ rule: 4, operation, message });
  for (const [name, listed] of Object.entries(entries)) {
    if (!CHECKED_ID_ADR_OPERATIONS.includes(name)) {
      add(
        name,
        `CHECKED_ID_OPERATIONS lists ${name}, which ADR-0034 does not allow. Use reference types, or record a new ADR`,
      );
    }
    const op = operations.find((o) => o.name === name);
    if (op === undefined) {
      add(
        name,
        `CHECKED_ID_OPERATIONS names ${name}, but no operation is called that. Remove the entry, or add it with the operation`,
      );
      continue;
    }
    const paths = rawUuidPaths(toJsonSchema(op.input, 'input'));
    const seen = new Set<string>();
    for (const path of listed) {
      if (!CHECKED_ID_ADR_PATHS.includes(path)) {
        add(
          name,
          `CHECKED_ID_OPERATIONS lists ${path}, which ADR-0034 does not allow. Use a reference type`,
        );
      }
      if (seen.has(path)) add(name, `CHECKED_ID_OPERATIONS lists ${path} twice. Remove one`);
      seen.add(path);
      if (!paths.includes(path)) {
        add(
          name,
          `CHECKED_ID_OPERATIONS names ${path}, which is not a uuid in the input. Remove it`,
        );
      }
      if ((op.opaqueIds ?? []).includes(path)) {
        add(
          name,
          `${path} is both opaque and checked. A checked id is always looked up: remove it from opaqueIds`,
        );
      }
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------
// Rule 9: lenient references (SPEC-003 §4 and §11, PLAN-020 S7)

/** One place where an input may hold a lenient reference. */
export interface LenientRefEntry {
  readonly operation: string;
  /** Input path as §11 names them: `position.after`, `updates[].issue`, `updates[].addLabels[]`. */
  readonly path: string;
  /** The value of `x-surface-ref-mode` at that path. */
  readonly form: RefMode;
}

/**
 * Every place an operation may declare a lenient reference, pinned like `OPAQUE_ID_OPERATIONS`.
 * `issue.update` `position.after` and `position.before` (`orAbsent`, PLAN-020 S9) came with the
 * `position` input; PLAN-022 adds its bulk entries. Adding an entry is a
 * reviewed decision, because a lenient reference changes what an invisible row answers.
 */
export const LENIENT_REF_OPERATIONS: readonly LenientRefEntry[] = [
  { operation: 'issue.update', path: 'position.after', form: 'orAbsent' },
  { operation: 'issue.update', path: 'position.before', form: 'orAbsent' },
  // PLAN-022 S9b: a patch's issue is skipped when it does not resolve; its other references fail
  // only their own element (SPEC-022 §6.2 items 1 and 2).
  { operation: 'issue.bulkUpdate', path: 'updates[].issue', form: 'eachOrSkip' },
  { operation: 'issue.bulkUpdate', path: 'updates[].status', form: 'elementFail' },
  { operation: 'issue.bulkUpdate', path: 'updates[].assignee', form: 'elementFail' },
  { operation: 'issue.bulkUpdate', path: 'updates[].cycle', form: 'elementFail' },
  { operation: 'issue.bulkUpdate', path: 'updates[].project', form: 'elementFail' },
  { operation: 'issue.bulkUpdate', path: 'updates[].milestone', form: 'elementFail' },
  { operation: 'issue.bulkUpdate', path: 'updates[].parent', form: 'elementFail' },
  { operation: 'issue.bulkUpdate', path: 'updates[].addLabels[]', form: 'elementFail' },
  { operation: 'issue.bulkUpdate', path: 'updates[].removeLabels[]', form: 'elementFail' },
  // PLAN-022 S10: the neighbours of a patch's `position` are absent when they do not resolve.
  { operation: 'issue.bulkUpdate', path: 'updates[].position.after', form: 'orAbsent' },
  { operation: 'issue.bulkUpdate', path: 'updates[].position.before', form: 'orAbsent' },
  // PLAN-022 S11: an issue that does not resolve is skipped, never fails the call.
  { operation: 'issue.bulkDelete', path: 'issues[]', form: 'eachOrSkip' },
  { operation: 'issue.bulkRestore', path: 'issues[]', form: 'eachOrSkip' },
  // SPEC-021 §6, SPEC-023 §6: removing a favorite or a recent that is already gone succeeds (the
  // recent answers like an unknown one in its handler).
  { operation: 'favorite.remove', path: 'favorite', form: 'orAbsent' },
  { operation: 'recent.remove', path: 'recent', form: 'orAbsent' },
];

/**
 * The mutations that go on the undo stack (SPEC-022 §4.3, SPEC-003 §11 rule 9), pinned like
 * `OPAQUE_ID_OPERATIONS`: each declares `inverse`, and no other operation does. The SPEC-021 and
 * SPEC-023 families (views, preferences, favorites, recents) never enter the stack (E42).
 */
export const UNDOABLE_OPERATIONS: readonly string[] = [
  'issue.update',
  'issue.bulkUpdate',
  'issue.delete',
  'issue.bulkDelete',
  'issue.restore',
  'issue.bulkRestore',
  'issue.bulkCreate',
  'relation.create',
  'relation.delete',
  'attachment.delete',
  'document.update',
  'document.delete',
  'document.restore',
  'resourceLink.update',
  'resourceLink.delete',
  'template.update',
  'template.delete',
  // SPEC-040 §6: the opposite call.
  'subscription.set',
  // SPEC-042 §6: the Triage status is set back.
  'triage.accept',
  'triage.decline',
];

function inverseOnlyWhereListed(op: AnyOperation, add: (rule: LintRule, message: string) => void) {
  const listed = UNDOABLE_OPERATIONS.includes(op.name);
  if (listed && op.kind !== 'mutation') {
    add(9, 'is in UNDOABLE_OPERATIONS but is not a mutation. Only mutations can be undone');
  } else if (listed && op.inverse === undefined) {
    add(9, 'is in UNDOABLE_OPERATIONS, so it must declare inverse (SPEC-022 §4.3)');
  } else if (!listed && op.inverse !== undefined) {
    add(
      9,
      'declares inverse but is not in UNDOABLE_OPERATIONS. List it there (and in SPEC-022 §4.3), or remove inverse',
    );
  }
}

/**
 * Rule 9, both ways: every location of `operations` that carries `x-surface-ref-mode` has an entry
 * with the same operation, path and form, and every entry finds its marker at its path. A pure
 * function so tests can feed it fixtures. It reads every operation, internal and `systemOnly` ones
 * included, because the executor honours the marker for all of them.
 */
export function lenientRefProblems(
  operations: readonly AnyOperation[],
  entries: readonly LenientRefEntry[],
): LintProblem[] {
  const problems: LintProblem[] = [];
  const add = (operation: string, message: string) =>
    problems.push({ rule: 9, operation, message });
  const marked = new Map<string, Map<string, unknown>>();
  for (const op of operations) {
    marked.set(String(op.name), markedPaths(toJsonSchema(op.input, 'input')));
  }

  for (const [operation, paths] of marked) {
    for (const [path, mode] of paths) {
      const entry = entries.find((e) => e.operation === operation && e.path === path);
      if (entry === undefined) {
        add(
          operation,
          `input ${path} is a lenient reference (${String(mode)}), which is not in LENIENT_REF_OPERATIONS. Use a plain reference type, or list it (§4, §11 rule 9)`,
        );
      } else if (entry.form !== mode) {
        add(
          operation,
          `input ${path} is ${String(mode)}, but LENIENT_REF_OPERATIONS lists it as ${entry.form}. Make them match`,
        );
      }
    }
  }

  const seen = new Set<string>();
  for (const entry of entries) {
    const id = `${entry.operation}\0${entry.path}`;
    if (seen.has(id)) {
      add(entry.operation, `LENIENT_REF_OPERATIONS lists ${entry.path} twice. Remove one`);
    }
    seen.add(id);
    const paths = marked.get(entry.operation);
    if (paths === undefined) {
      add(
        entry.operation,
        `LENIENT_REF_OPERATIONS names ${entry.path}, but no operation is called ${entry.operation}. Remove the entry, or add it with the operation`,
      );
    } else if (paths.get(entry.path) === undefined) {
      add(
        entry.operation,
        `LENIENT_REF_OPERATIONS names ${entry.path} as ${entry.form}, but the input has no ${SURFACE_REF_MODE_KEY} there. Add the marker, or remove the entry`,
      );
    }
  }
  return problems;
}

/** Input paths (`[]` for array items) whose schema carries the reference mode marker, with its value. */
function markedPaths(root: JsonSchema): Map<string, unknown> {
  const found = new Map<string, unknown>();
  const visit = (node: unknown, path: string, depth: number): void => {
    if (depth > 12 || !isSchema(node)) return;
    const mode = node[SURFACE_REF_MODE_KEY];
    if (mode !== undefined) found.set(path === '' ? ROOT : path, mode);
    for (const [key, child] of Object.entries(node.properties ?? {})) {
      visit(child, path === '' ? key : `${path}.${key}`, depth + 1);
    }
    visit(node.items, `${path}[]`, depth + 1);
    for (const variant of [...(node.anyOf ?? []), ...(node.oneOf ?? []), ...(node.allOf ?? [])]) {
      visit(variant, path, depth + 1);
    }
    const name = /^#\/\$defs\/([^/]+)$/.exec(node.$ref ?? '')?.[1];
    if (name !== undefined) visit(root.$defs?.[name], path, depth + 1);
  };
  visit(root, '', 0);
  return found;
}

/** Rule 10 (SPEC-060 §5.2): showing a secret to a script is how it leaks. */
function secretOutputSessionOnly(op: AnyOperation, add: Add): void {
  if (op.secretOutput !== undefined && op.sessionOnly !== true) {
    add(
      10,
      'has secretOutput, so set sessionOnly: true. A key must never receive a secret shown once',
    );
  }
}

const DESTRUCTIVE_VERB = /^(delete|remove|purge|deactivate)(?![a-z])/;

function destructive(op: AnyOperation, add: Add): void {
  if (DESTRUCTIVE_VERB.test(verbOf(op)) && op.destructive !== true) {
    add(5, `${verbOf(op)} removes data or access, so set destructive: true`);
  }
}

const LIST_INPUT = toJsonSchema(z.object(listInput), 'input');
const CONNECTION = toCompactSchema(connectionOf(z.object({})), 'output');

/** ADR-0042: lists with a page shape of their own, set by their spec. */
export const OWN_PAGE_SHAPE_OPERATIONS: readonly string[] = ['audit.list'];

/** §7.1: `*.list` queries spread `listInput` and return `connectionOf(node)`. */
function listConventions(op: AnyOperation, add: Add): void {
  if (!/^list(?![a-z])/.test(verbOf(op)) || OWN_PAGE_SHAPE_OPERATIONS.includes(op.name)) return;
  const fix = 'spread listInput into the input and wrap the node schema with connectionOf (§7.1)';
  if (op.kind !== 'query') add(6, 'a list must be a query');
  // The exported JSON Schema keeps bounds and defaults (limit 1–100, default 25), so compare it.
  const input = toJsonSchema(op.input, 'input');
  const required = new Set(input.required ?? []);
  for (const [key, want] of Object.entries(LIST_INPUT.properties ?? {})) {
    const have = input.properties?.[key];
    if (required.has(key) || JSON.stringify(have) !== JSON.stringify(want)) {
      add(6, `input ${key} differs from a list's: ${fix}`);
    }
  }
  const output = toCompactSchema(op.output, 'output');
  for (const [path, want] of Object.entries(CONNECTION)) {
    const have = output[path];
    const ok =
      path === 'nodes'
        ? have?.required === true && have.type.endsWith('[]')
        : sameField(have, want);
    if (!ok) add(6, `output ${path} differs from a list's: ${fix}`);
  }
}

// ---------------------------------------------------------------------------------------------
// Rule 8

function breakingChanges(
  operations: readonly AnyOperation[],
  snapshot: CatalogSnapshot,
): LintProblem[] {
  const current = catalogSnapshot(operations).operations;
  const problems: LintProblem[] = [];
  const add = (operation: string, message: string) =>
    problems.push({ rule: 8, operation, message });
  const fix = 'Add a new operation instead and mark this one deprecated (Decision Q3)';

  for (const [name, entry] of Object.entries(current)) {
    const replacedBy = entry.deprecated?.replacedBy;
    if (replacedBy !== undefined && current[replacedBy] === undefined) {
      add(name, `is deprecated in favour of ${replacedBy}, which is not a public operation`);
    }
  }
  for (const [name, released] of Object.entries(snapshot.operations)) {
    const now = current[name];
    if (now === undefined) {
      const replacedBy = released.deprecated?.replacedBy;
      if (replacedBy === undefined || current[replacedBy] === undefined) {
        add(name, `was released and is now gone. Keep it, deprecated, until a release replaces it`);
      }
      continue;
    }
    const changes = [
      ...(now.kind === released.kind ? [] : [`kind changed from ${released.kind} to ${now.kind}`]),
      ...inputBreaks(released.input, now.input),
      ...outputBreaks(released.output, now.output),
    ];
    for (const change of changes) add(name, `${change}. ${fix}`);
  }
  return problems;
}

type Fields = Readonly<Record<string, SnapshotField>>;

/** Callers' old inputs must stay valid: nothing removed, newly required or narrowed. */
function inputBreaks(before: Fields, after: Fields): string[] {
  const out: string[] = [];
  for (const [path, was] of Object.entries(before)) {
    const now = after[path];
    if (now === undefined) {
      if (!removedWithParent(path, before, after)) out.push(`input ${path} was removed`);
      continue;
    }
    const lost = types(was.type).filter((t) => !covers(types(now.type), t));
    if (lost.length > 0) out.push(`input ${path} no longer accepts ${lost.join(', ')}`);
    // A narrowed type brings its own bounds (an int's safe range); one message is enough.
    if (lost.length === 0) out.push(...tighterBounds(path, was, now));
    if (now.pattern !== undefined && now.pattern !== was.pattern) {
      out.push(`input ${path} must now match the pattern ${now.pattern}`);
    }
    if (now.closed && !was.closed) {
      const what = path === ROOT ? 'input' : `input ${path}`;
      out.push(`${what} now rejects fields it does not name`);
    }
    if (now.enum && (!was.enum || was.enum.some((v) => !now.enum?.includes(v)))) {
      const gone = was.enum?.filter((v) => !now.enum?.includes(v)) ?? [];
      out.push(
        gone.length > 0
          ? `input ${path} no longer accepts ${gone.map((v) => JSON.stringify(v)).join(', ')}`
          : `input ${path} now accepts only ${now.enum.map((v) => JSON.stringify(v)).join(', ')}`,
      );
    }
    if (now.format !== undefined && now.format !== was.format) {
      out.push(`input ${path} now requires format ${now.format}`);
    }
  }
  for (const [path, now] of Object.entries(after)) {
    if (now.required !== true || before[path]?.required === true) continue;
    // A required child of a new optional parent breaks nobody: old inputs leave the parent out.
    if (path === ROOT) continue;
    const parent = parentOf(path);
    if (before[parent] !== undefined) out.push(`input ${path} is now required`);
  }
  return out;
}

function tighterBounds(path: string, was: SnapshotField, now: SnapshotField): string[] {
  const out: string[] = [];
  const check = (bound: Bound, tighter: (n: number, w: number) => boolean) => {
    const n = now.bounds?.[bound];
    const w = was.bounds?.[bound];
    if (n === undefined || (w !== undefined && !tighter(n, w))) return;
    out.push(`input ${path} now has ${bound} ${n}${w === undefined ? '' : ` (was ${w})`}`);
  };
  for (const bound of MIN_BOUNDS) check(bound, (n, w) => n > w);
  for (const bound of MAX_BOUNDS) check(bound, (n, w) => n < w);
  return out;
}

/** Callers' reads of old outputs must keep working: nothing removed, made optional or widened. */
function outputBreaks(before: Fields, after: Fields): string[] {
  const out: string[] = [];
  for (const [path, was] of Object.entries(before)) {
    const now = after[path];
    if (now === undefined) {
      if (!removedWithParent(path, before, after)) out.push(`output ${path} was removed`);
      continue;
    }
    if (was.required === true && now.required !== true) {
      out.push(`output ${path} is no longer always present`);
    }
    const added = types(now.type).filter((t) => !covers(types(was.type), t));
    if (added.length > 0) out.push(`output ${path} can now be ${added.join(', ')}`);
    // New enum values are additive (a new status category): consumers must handle unknown ones.
    if (was.enum && !now.enum) out.push(`output ${path} is no longer limited to its values`);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------

function snapshotEntry(op: AnyOperation): SnapshotEntry {
  return {
    kind: op.kind,
    ...(op.deprecated ? { deprecated: { ...op.deprecated } } : {}),
    input: snapshotFields(toJsonSchema(op.input, 'input'), 'input'),
    output: snapshotFields(toJsonSchema(op.output, 'output'), 'output'),
  };
}

const ROOT = '$';
/** Relations embed one level (§7.2), so real schemas are shallow; this stops recursive ones. */
const MAX_SNAPSHOT_DEPTH = 8;

/**
 * Every field of a schema, from its JSON Schema rather than the compact one: the compact schema
 * is written for readers (it folds item nullability into `string[]` and drops bounds), while a
 * breaking-change check needs both. Descriptions and defaults are left out: rewording is not a
 * schema change, and a removed default shows up as a newly required field.
 */
function snapshotFields(root: JsonSchema, io: 'input' | 'output'): Record<string, SnapshotField> {
  const out: Record<string, SnapshotField> = {};
  const visit = (
    node: JsonSchema,
    path: string,
    required: boolean,
    depth: number,
    refs: ReadonlySet<string>,
  ): void => {
    const ref = node.$ref;
    if (ref !== undefined) {
      const target = ref === '#' ? root : root.$defs?.[/^#\/\$defs\/([^/]+)$/.exec(ref)?.[1] ?? ''];
      if (refs.has(ref) || !isSchema(target)) {
        out[path] = { type: 'object', ...(required ? { required: true as const } : {}) };
        return;
      }
      visit({ ...target, ...withoutRef(node) }, path, required, depth, new Set([...refs, ref]));
      return;
    }
    const { inner, nullable } = splitNull(node);
    const isRef =
      typeof node[SURFACE_REF_KEY] === 'string' || typeof inner[SURFACE_REF_KEY] === 'string';
    out[path] = {
      type: snapshotType(inner) + (nullable ? '|null' : ''),
      ...(required ? { required: true as const } : {}),
      ...(isRef ? {} : valueRules(inner, io)),
    };
    if (isRef || depth >= MAX_SNAPSHOT_DEPTH) return;
    const keys = new Set(Array.isArray(inner.required) ? inner.required : []);
    for (const [key, child] of Object.entries(inner.properties ?? {})) {
      if (!isSchema(child)) continue;
      visit(child, path === ROOT ? key : `${path}.${key}`, keys.has(key), depth + 1, refs);
    }
    if (inner.type === 'array' && isSchema(inner.items)) {
      // An element is always present; whether it can be null is its own type.
      visit(inner.items, `${path}[]`, true, depth + 1, refs);
    }
  };
  visit(root, ROOT, true, 0, new Set());
  return out;
}

function valueRules(node: JsonSchema, io: 'input' | 'output'): Partial<SnapshotField> {
  const rules: { -readonly [K in keyof SnapshotField]?: SnapshotField[K] } = {};
  if (Array.isArray(node.enum)) rules.enum = node.enum;
  else if (node.const !== undefined) rules.enum = [node.const];
  if (typeof node.format === 'string') rules.format = node.format;
  if (io === 'output') return rules;
  const bounds: Partial<Record<Bound, number>> = {};
  for (const bound of [...MIN_BOUNDS, ...MAX_BOUNDS]) {
    const value = node[bound];
    if (typeof value === 'number') bounds[bound] = value;
  }
  if (Object.keys(bounds).length > 0) rules.bounds = bounds;
  if (typeof node.pattern === 'string' && rules.format === undefined) rules.pattern = node.pattern;
  if (node.type === 'object' && node.additionalProperties === false) rules.closed = true;
  return rules;
}

function snapshotType(node: JsonSchema): string {
  const ref = node[SURFACE_REF_KEY];
  if (typeof ref === 'string') return ref;
  if (typeof node.$ref === 'string') return 'object';
  if (typeof node.type === 'string') return node.type;
  if (Array.isArray(node.type)) return node.type.join('|');
  const variants = node.anyOf ?? node.oneOf;
  if (Array.isArray(variants)) {
    return [
      ...new Set(
        variants
          .filter(isSchema)
          .map((v) => splitNull(v).inner)
          .map(snapshotType),
      ),
    ].join('|');
  }
  return 'any';
}

/** `type: [x, "null"]` or `anyOf: [x, {type: "null"}]` as the non-null part and a flag. */
function splitNull(node: JsonSchema): { inner: JsonSchema; nullable: boolean } {
  if (Array.isArray(node.type) && node.type.includes('null')) {
    const rest = node.type.filter((t) => t !== 'null');
    return { inner: { ...node, type: rest.length === 1 ? rest[0] : rest }, nullable: true };
  }
  const variants = node.anyOf;
  if (Array.isArray(variants)) {
    const rest = variants.filter((v) => !(isSchema(v) && v.type === 'null'));
    if (rest.length < variants.length) {
      const [only] = rest;
      const inner =
        rest.length === 1 && isSchema(only)
          ? { ...withoutVariants(node), ...only }
          : { ...node, anyOf: rest };
      return { inner, nullable: true };
    }
  }
  return { inner: node, nullable: false };
}

function withoutRef(node: JsonSchema): JsonSchema {
  const { $ref: _ref, ...rest } = node;
  return rest;
}

function withoutVariants(node: JsonSchema): JsonSchema {
  const { anyOf: _anyOf, ...rest } = node;
  return rest;
}

/** Whether two compact fields agree on what a list convention fixes (type, required, values). */
function sameField(have: CompactField | undefined, want: CompactField): boolean {
  if (have === undefined) return false;
  const core = (f: CompactField) =>
    JSON.stringify([f.type, f.required ?? false, f.enum ?? null, f.format ?? null]);
  return core(have) === core(want);
}

/** Paths of uuid-formatted strings outside reference types, as dot-paths (`[]` for items). */
function rawUuidPaths(root: JsonSchema): string[] {
  const found = new Set<string>();
  const visit = (node: unknown, path: string, depth: number): void => {
    if (depth > 8 || !isSchema(node)) return;
    const schema = node;
    if (schema[SURFACE_REF_KEY] !== undefined) return;
    if (schema.format === 'uuid') found.add(path === '' ? '$' : path);
    for (const [key, child] of Object.entries(schema.properties ?? {})) {
      visit(child, path === '' ? key : `${path}.${key}`, depth + 1);
    }
    visit(schema.items, `${path}[]`, depth + 1);
    for (const variant of [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])]) {
      visit(variant, path, depth + 1);
    }
    const name = /^#\/\$defs\/([^/]+)$/.exec(schema.$ref ?? '')?.[1];
    if (name !== undefined) visit(root.$defs?.[name], path, depth + 1);
  };
  visit(root, '', 0);
  return [...found];
}

function isSchema(value: unknown): value is JsonSchema {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function types(type: string): string[] {
  return type.split('|');
}

function covers(set: readonly string[], type: string): boolean {
  return (
    set.includes(type) || set.includes('any') || (type === 'integer' && set.includes('number'))
  );
}

/** `a.b` → `a`, `a[]` → `a`, `a[].b` → `a[]`, a top-level field → the root, the root → ''. */
function parentOf(path: string): string {
  if (path === ROOT) return '';
  if (path.endsWith('[]')) return path.slice(0, -2);
  const dot = path.lastIndexOf('.');
  return dot < 0 ? ROOT : path.slice(0, dot);
}

/** Only the outermost removed field is reported. */
function removedWithParent(path: string, before: Fields, after: Fields): boolean {
  const parent = parentOf(path);
  return parent !== '' && before[parent] !== undefined && after[parent] === undefined;
}

function verbOf(op: AnyOperation): string {
  const name: unknown = op.name;
  return typeof name === 'string' ? (name.split('.')[1] ?? '') : '';
}

function operationIndex(operations: readonly AnyOperation[], name: string): number {
  const i = operations.findIndex((op) => op.name === name);
  return i < 0 ? operations.length : i;
}
