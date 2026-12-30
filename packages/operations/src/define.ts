import type { z } from 'zod';
import { isOperationDomain, type OperationDomain } from './domains.js';
import type { OptimisticStore } from './optimistic.js';
import type {
  KeyCreatePermission,
  KeyLevel,
  PermissionPredicates,
  ResolvedRefs,
} from '@surface/domain';
import { toJsonSchema, type JsonSchema } from './schema.js';
import { MAX_SKIPPED, skippedFieldSchema } from './skipped.js';
import { isUiContext, UI_CONTEXTS, type OperationUi } from './ui.js';

export type OperationKind = 'query' | 'mutation';

/** One call of an inverse (SPEC-003 §3.1, SPEC-022 §4.3): the operation and its raw input. */
export interface OperationCall {
  readonly op: string;
  readonly input: unknown;
  /**
   * The input key the caller fills with a fresh client id (UUIDv7) when it runs the call: an
   * inverse that creates a row cannot know that row's id (`attachment.delete`'s, S24).
   */
  readonly freshId?: string;
}

/**
 * What `inverse()` reads: the store as it was before the action was dispatched (base plus the
 * mutations pending before it). Read-only; the same lookups as `optimistic()`'s store.
 */
/** An input after `refit`, and what was left out of it, in a note's words. */
export interface Refitted {
  readonly input: unknown;
  readonly dropped: readonly string[];
}

export type InverseRead = Pick<OptimisticStore, 'get' | 'find' | 'neighbour'>;

/**
 * Declared by an operation that can skip elements of an input array (SPEC-003 §3.1, SPEC-022
 * §6.2 item 4). Its handler reports a skip with `ctx.skips.add(index, error, path?)`; the output
 * schema lists `skipped` (`skippedSchema`), which the executor fills and a handler never returns.
 */
export interface OperationSkips {
  readonly inputKey: 'updates' | 'issues';
}

export interface Deprecation {
  /** Release that deprecated the operation, like `0.3.0`. */
  readonly since: string;
  /** Name of the operation to use instead. */
  readonly replacedBy: string;
}

/**
 * An operation declaration (SPEC-003 §3.1). Generics stay on input and output only (PLAN-003
 * risks): the parsed input type flows to `permission`, `optimistic` and the server handler,
 * and the raw input type flows to `examples` and the client `dispatch`.
 *
 * Callbacks use method syntax so a concrete operation is assignable to `AnyOperation`.
 */
export interface OperationDef<
  Name extends string = string,
  Kind extends OperationKind = OperationKind,
  In extends z.ZodType = z.ZodType,
  Out extends z.ZodType = z.ZodType,
> {
  /** `<domain>.<verb>`, camelCase verb. Immutable once released. */
  readonly name: Name;
  readonly kind: Kind;
  readonly domain: OperationDomain;
  /** ≤ 80 characters, imperative, sentence case ("Update a team's name…"). */
  readonly summary: string;
  /** ≤ 400 characters. Mentions accepted reference formats and side effects. */
  readonly description: string;
  /** At least 2 natural-language phrasings a user or AI might use (registry lint rule 1). */
  readonly keywords: readonly string[];
  /** Uses reference types for every foreign entity (SPEC-003 §4). */
  readonly input: In;
  readonly output: Out;
  /** Runs after references are resolved and visibility-checked (SPEC-003 §5). */
  permission(p: PermissionPredicates, refs: ResolvedRefs, input: z.output<In>): boolean;
  /** `true` for deletes, purges, member removal, role changes and deactivation. */
  readonly destructive: boolean;
  /**
   * Counts added to the operation's log line, never content (SPEC-003 §3.1; PLAN-023 S4). Called
   * with the parsed input and, only when the call succeeded, the full output.
   */
  logFields?(input: z.output<In>, output: z.output<Out> | undefined): OperationLogFields;
  /**
   * The rate bucket this operation draws from instead of its kind's (SPEC-003 §3.1; PLAN-023 S1).
   * A synced call refused by the `recent` bucket is a final rejected result, so the queue goes on.
   */
  readonly rateBucket?: 'recent';
  /** At least one; each must validate against `input` and run against the seed fixture. */
  readonly examples: readonly z.input<In>[];
  /** Command-menu metadata, for mutations used in the UI. */
  readonly ui?: OperationUi;
  /** Client-side prediction over the overlay. Mutations only; pure and deterministic (§8). */
  optimistic?(store: OptimisticStore, input: z.output<In>): void;
  /**
   * The calls that undo this action, from the pre-state (SPEC-022 §4.3). Called **once per
   * action** with the whole action's input (every chunk), before the first chunk is dispatched.
   * `[]`: the action changed nothing, so there is nothing to undo and no entry. `null`: it changed
   * something that cannot be restored (no pre-state, or not restorable), a barrier. Pure. Only
   * the operations in `UNDOABLE_OPERATIONS` (`lint.ts`) declare it (§11 rule 9).
   */
  inverse?(input: z.output<In>, read: InverseRead): readonly OperationCall[] | null;
  /**
   * Fits an input that undo or redo is about to send to the store as it is now: what the server
   * would refuse is left out, so one stale value doesn't lose the rest (SPEC-044 AC-10).
   * `dropped` names what was left out, for the toast. Pure.
   */
  refit?(input: unknown, read: InverseRead): Refitted;
  /**
   * The output holds a secret shown once, such as a link whose hash alone is stored. The executor
   * never stores it for an idempotent replay, and a repeated `clientMutationId` is refused with
   * `replayMessage`, which says how to get a new one (SPEC-003 §6 step 6; PLAN-001 S9).
   */
  readonly secretOutput?: { readonly replayMessage: string };
  /**
   * Content mutations only: the content parent (an Issue) the mutation writes under. Client
   * dispatch awaits that parent's hydration before running `optimistic` (SPEC-011 §5.3 step 6;
   * wired in PLAN-011 S5b). Refused on a query.
   */
  contentParent?(input: z.output<In>): ContentParentRef;
  /**
   * Input paths (`teamId`, `data.labelIds[]`, as registry lint names them) whose uuids the server
   * stores without resolving them, so a reference type would be wrong: resolving checks
   * visibility, and these must not (a draft's team and issue, and the choices it keeps, SPEC-012
   * §4.3, D23). Exempt from §11 rule 4; each must name a uuid path of the input, or rule 4 flags
   * it. Only the operations in `OPAQUE_ID_OPERATIONS` (`lint.ts`) may set it (ADR-0025).
   */
  readonly opaqueIds?: readonly string[];
  /** Hidden from the API, the catalog and MCP (`debug.*`). Dev-only debug operations. */
  readonly internal?: boolean;
  /**
   * Callable only by the `system` actor (jobs), in every environment. Hidden from the API, the
   * catalog, OpenAPI, MCP and the command menu, and exempt from lint rule 2's seed run and rule 4
   * (SPEC-003 §3.1, §11).
   */
  readonly systemOnly?: true;
  /**
   * `true`: only `user` actors (a signed-in browser) and the system actor may call it. A key gets
   * `FORBIDDEN` at step 3, before its input is read, and never sees the name in a catalog or in
   * "did you mean" suggestions. OpenAPI marks it `x-surface-session-only`. Every operation that
   * gives another person access, and every `secretOutput` operation, sets it (SPEC-060 §5.2;
   * SPEC-003 §3.1, lint rule 10). A registry test pins the exact list.
   */
  readonly sessionOnly?: true;
  /**
   * The permission an API key needs (SPEC-060 §5.6): `read` for queries and `write` for
   * mutations unless this says otherwise. Only `admin` is ever set, for operations nobody but an
   * Admin may run. A registry test pins the result for every public operation that isn't
   * `sessionOnly`, so each new operation is a reviewed choice.
   */
  readonly keyPermission?: Extract<KeyLevel, 'admin'>;
  /** The Create permission that also allows this one mutation (`issue.create`, `comment.create`). */
  readonly createKeyPermission?: KeyCreatePermission;
  /**
   * The top-level output fields a key that can't read (only Create permissions) may get, and
   * nothing else: `issue.create` has `id`, `identifier` and `url`, `comment.create` has `id`. The
   * executor cuts the result to them after a replay is loaded and before `fields` is applied, and
   * refuses a `fields` entry outside them. Every operation with `createKeyPermission` must list
   * them, and no other may (SPEC-060 §5.6; SPEC-003 §3.1).
   */
  readonly createOnlyFields?: readonly string[];
  readonly deprecated?: Deprecation;
  /** Mutations only: which input array can have elements skipped (SPEC-022 §6.2 item 4). */
  readonly skips?: OperationSkips;
}

/** The content parent a mutation writes under (SPEC-003 §3.1, SPEC-011 §5.3), e.g. an Issue. */
export interface ContentParentRef {
  readonly model: string;
  readonly id: string;
}

/** Any operation, for registries and generic code. */
export type AnyOperation = OperationDef;

/** What a caller passes (client `dispatch`, HTTP body `input`): the schema's input side. */
export type InputOf<Op extends AnyOperation> = z.input<Op['input']>;
/** What `permission`, `optimistic` and the server handler receive: the parsed input. */
export type ParsedInputOf<Op extends AnyOperation> = z.output<Op['input']>;
/** What a successful call returns before `fields` shaping. */
export type OutputOf<Op extends AnyOperation> = z.output<Op['output']>;

/**
 * Queries never write, so a query with `optimistic` or `contentParent` is a type error as well as
 * a runtime one.
 */
type KindRules<Kind extends OperationKind> = Kind extends 'query'
  ? { readonly optimistic?: never; readonly contentParent?: never }
  : unknown;

export const OPERATION_NAME_PATTERN = /^[a-z][a-zA-Z]*\.[a-z][a-zA-Z]*$/;
export const SUMMARY_MAX_LENGTH = 80;
export const DESCRIPTION_MAX_LENGTH = 400;

export class OperationDefinitionError extends Error {
  override readonly name = 'OperationDefinitionError';
  constructor(
    readonly operation: string,
    readonly problems: readonly string[],
  ) {
    super(`Operation "${operation}" is invalid: ${problems.join('; ')}`);
  }
}

/**
 * The definition-time checks (PLAN-003 S1). They cover what a typo can break and the types
 * can't: name shape, domain, summary and description. The registry lint (S7) adds the rest.
 */
export function definitionProblems(def: AnyOperation): string[] {
  return definitionChecks(def).map((problem) => problem.message);
}

/**
 * A definition problem and the registry-lint rule it breaks (SPEC-003 §11): 1 for the required
 * fields (summary, description and its length), 7 for naming and the other §3.1 format checks.
 */
export interface DefinitionCheck {
  readonly rule: 1 | 7;
  readonly message: string;
}

/** The checks `defineOperation` runs, each tagged with its §11 rule for `registry:lint`. */
export function definitionChecks(def: AnyOperation): DefinitionCheck[] {
  const problems: DefinitionCheck[] = [];
  const add = (rule: 1 | 7, message: string): void => {
    problems.push({ rule, message });
  };
  // Runtime guards repeat some type-level rules because plain-JS callers and casts exist.
  const name: unknown = def.name;
  const kind: unknown = def.kind;
  const domain: unknown = def.domain;
  const summary: unknown = def.summary;
  const description: unknown = def.description;

  if (typeof name !== 'string' || !OPERATION_NAME_PATTERN.test(name)) {
    add(7, 'name must be <domain>.<verb> with a camelCase verb, like team.update');
  }
  if (kind !== 'query' && kind !== 'mutation') {
    add(7, 'kind must be "query" or "mutation"');
  }
  if (!isOperationDomain(domain)) {
    add(
      7,
      `domain "${String(domain)}" is not in domain-model §7. Use one of the listed domains, like team`,
    );
  }
  if (typeof summary !== 'string' || summary.trim() === '') {
    add(1, 'summary is required, like "Update a team\'s name"');
  } else {
    if (summary.length > SUMMARY_MAX_LENGTH) {
      add(7, `summary must be ${SUMMARY_MAX_LENGTH} characters or fewer (${summary.length})`);
    }
    if (!/^\p{Lu}/u.test(summary)) {
      add(7, 'summary must start with a capital letter, like "Update a team"');
    }
  }
  if (typeof description !== 'string' || description.trim() === '') {
    add(1, 'description is required: say what it changes and which references it accepts');
  } else if (description.length > DESCRIPTION_MAX_LENGTH) {
    add(
      1,
      `description must be ${DESCRIPTION_MAX_LENGTH} characters or fewer (${description.length})`,
    );
  }
  if (kind === 'query' && def.optimistic !== undefined) {
    add(7, 'queries cannot have optimistic(): only mutations change the store');
  }
  if (kind === 'query' && def.contentParent !== undefined) {
    add(7, 'queries cannot have contentParent(): only mutations write content');
  }
  const systemOnly: unknown = def.systemOnly;
  if (systemOnly !== undefined && systemOnly !== true) {
    add(7, 'systemOnly must be true or left out');
  }
  if (systemOnly === true && def.ui !== undefined) {
    add(7, 'a systemOnly operation is hidden from the command menu, so it cannot have ui');
  }
  // SPEC-003 §3.1: every `ui.contexts` value is one of UI_CONTEXTS (PLAN-022 S3).
  const uiContexts: unknown = def.ui?.contexts;
  if (def.ui !== undefined && !Array.isArray(uiContexts)) {
    add(7, `ui.contexts must be a list of contexts: ${UI_CONTEXTS.join(', ')}`);
  } else if (Array.isArray(uiContexts)) {
    for (const context of uiContexts) {
      if (!isUiContext(context)) {
        add(
          7,
          `ui.contexts has "${String(context)}", which is not a command context. Use one of: ${UI_CONTEXTS.join(', ')}`,
        );
      }
    }
  }
  const sessionOnly: unknown = def.sessionOnly;
  if (sessionOnly !== undefined && sessionOnly !== true) {
    add(7, 'sessionOnly must be true or left out');
  }
  const keyPermission: unknown = def.keyPermission;
  if (keyPermission !== undefined && keyPermission !== 'admin') {
    add(
      7,
      'keyPermission must be "admin" or left out: queries default to read, mutations to write',
    );
  }
  const skips: unknown = def.skips;
  if (skips !== undefined) skipsProblems(def, skips, kind, add);
  const rateBucket: unknown = def.rateBucket;
  if (rateBucket !== undefined && (rateBucket !== 'recent' || kind !== 'mutation')) {
    add(7, 'rateBucket must be "recent" on a mutation, or left out');
  }
  if (def.createKeyPermission !== undefined && kind !== 'mutation') {
    add(7, 'createKeyPermission is for mutations: it names the Create permission that allows one');
  }
  for (const problem of createOnlyProblems(def, kind)) add(7, problem);
  return problems;
}

/**
 * SPEC-060 §5.6: `createOnlyFields` names real top-level output fields, and pairs with
 * `createKeyPermission`. An output with no top-level `properties` (an array, a string, a union)
 * has no such field, so every entry is refused as "not a top-level output field".
 */
function createOnlyProblems(def: AnyOperation, kind: unknown): string[] {
  const fields: unknown = def.createOnlyFields;
  if (fields === undefined) {
    return def.createKeyPermission === undefined
      ? []
      : [
          'createKeyPermission needs createOnlyFields: a key with only a Create permission gets just those fields',
        ];
  }
  if (def.createKeyPermission === undefined) {
    return [
      "createOnlyFields is for operations with createKeyPermission, the only ones a key that can't read may run",
    ];
  }
  if (kind !== 'mutation') return ['createOnlyFields is for mutations'];
  if (!Array.isArray(fields) || fields.length === 0) {
    return ['createOnlyFields must list at least one output field, like ["id"]'];
  }
  const listed: unknown[] = fields;
  const problems: string[] = [];
  let known: ReadonlySet<string> | undefined;
  try {
    known = new Set(Object.keys(toJsonSchema(def.output, 'output').properties ?? {}));
  } catch {
    // Fail closed: the fields can't be checked, and the registry lint isn't guaranteed to
    // reject this definition (it would throw while snapshotting, not report a rule).
    problems.push(
      "createOnlyFields can't be checked because the output isn't a schema that describes its fields. Use a z.object output",
    );
  }
  const seen = new Set<unknown>();
  for (const field of listed) {
    if (typeof field !== 'string' || field === '' || field.includes('.')) {
      problems.push(
        'createOnlyFields entries must be top-level output field names, like "id" (no dots)',
      );
    } else if (known !== undefined && !known.has(field)) {
      problems.push(`createOnlyFields names "${field}", which is not a top-level output field`);
    }
    if (seen.has(field)) problems.push(`createOnlyFields lists "${String(field)}" twice`);
    seen.add(field);
  }
  return problems;
}

/** The definition's own `skips`, kept in its type so a handler can't return `skipped` (S5). */
type SkipsMark<Skips extends OperationSkips | undefined> = Skips extends OperationSkips
  ? { readonly skips: Skips }
  : unknown;

/**
 * Declares an operation (SPEC-003 §3). Throws `OperationDefinitionError` when the definition
 * is malformed. The checks always run: they are cheap, run once at module load, and need no
 * environment flag, so a broken definition fails every test that imports it.
 */
export function defineOperation<
  const Name extends string,
  Kind extends OperationKind,
  In extends z.ZodType,
  Out extends z.ZodType,
  const Skips extends OperationSkips | undefined = undefined,
>(
  def: OperationDef<Name, Kind, In, Out> & KindRules<Kind> & { readonly skips?: Skips },
): OperationDef<Name, Kind, In, Out> & SkipsMark<Skips> {
  const problems = definitionProblems(def);
  if (problems.length > 0) {
    throw new OperationDefinitionError(String(def.name), problems);
  }
  // `Skips` is read from this same `def`, so the mark in the type is the value's own.
  return Object.freeze({ ...def }) as OperationDef<Name, Kind, In, Out> & SkipsMark<Skips>;
}

/**
 * The checks for `skips` (SPEC-003 §3.1, §11 rule 7): a mutation; `inputKey` names a required
 * array of the input with at most 250 elements (the channel indexes into it and `skipped` holds
 * at most 250 entries); the output's `skipped` is exactly `skippedSchema`; and no key-limited
 * answer: a key that can't read never gets `skipped` (SPEC-060 §5.6, SPEC-061 §4.7), so it can't
 * be combined with `createOnlyFields` or `createKeyPermission`.
 */
function skipsProblems(
  def: AnyOperation,
  skips: unknown,
  kind: unknown,
  add: (rule: 1 | 7, message: string) => void,
): void {
  const inputKey: unknown =
    typeof skips === 'object' && skips !== null ? Reflect.get(skips, 'inputKey') : undefined;
  if (inputKey !== 'updates' && inputKey !== 'issues') {
    add(7, 'skips.inputKey must be "updates" or "issues"');
  } else {
    const input = inputJsonSchema(def);
    const list = input?.properties?.[inputKey];
    const required =
      input !== undefined && Array.isArray(input.required) && input.required.includes(inputKey);
    if (typeof list !== 'object' || list.type !== 'array' || !required) {
      add(7, `skips.inputKey "${inputKey}" must name a required array in the input`);
    } else if (typeof list.maxItems !== 'number' || list.maxItems > MAX_SKIPPED) {
      add(7, `the input array "${inputKey}" must allow at most ${MAX_SKIPPED} elements`);
    }
  }
  if (kind !== 'mutation') add(7, 'skips is for mutations: only they skip input elements');
  // Both sides are read as a field of an object: a root schema carries `$schema`, a nested one
  // does not, so only like is compared with like. A schema JSON Schema can't describe makes the
  // export throw: that is a refusal too, not a raw error out of `defineOperation`.
  let skippedOk: boolean;
  try {
    const output = toJsonSchema(def.output, 'output');
    const declared = output.properties?.skipped;
    const required = Array.isArray(output.required) && output.required.includes('skipped');
    skippedOk =
      required &&
      typeof declared === 'object' &&
      JSON.stringify(declared) === JSON.stringify(skippedFieldSchema());
  } catch {
    skippedOk = false;
  }
  if (!skippedOk) {
    add(7, 'an operation with skips must list skipped: skippedSchema in its output schema');
  }
  if (Reflect.get(def, 'createOnlyFields') !== undefined || def.createKeyPermission !== undefined) {
    add(7, 'skips can not be combined with createOnlyFields or createKeyPermission');
  }
}

/** The input's JSON Schema, or `undefined` when it can't be described (the rule then refuses). */
function inputJsonSchema(def: AnyOperation): JsonSchema | undefined {
  try {
    return toJsonSchema(def.input, 'input');
  } catch {
    return undefined;
  }
}

/** What `logFields` may add to the log line. A new key needs a spec change. */
export interface OperationLogFields {
  readonly queryLength?: number;
  readonly resultCount?: number;
}
