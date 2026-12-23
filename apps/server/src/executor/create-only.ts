/**
 * Keys that can't read (SPEC-060 §5.6, PLAN-060 S2): a key with only Create issues, Create
 * comments or both. A create's normal answer or its errors could show such a key stored data
 * (a label's name, an issue's current identifier, the people an ambiguous name matched), so:
 *
 * - the result is cut to the operation's `createOnlyFields` and has no `lastSyncId`;
 * - `fields` may name only those fields, and any other is refused before anything runs;
 * - every error from step 7 onwards is replaced by one fixed message per code.
 *
 * The cut sits between loading a replay and applying `fields`. `skipped` (SPEC-022) goes after
 * both, on new calls and replays: `execute.ts` copies it from the cut result with
 * `restoreSkipped(shaped, cut)`, never from the stored one. An operation with `skips` can't be run
 * by such a key (the definition is refused, and step 3 refuses it), and if one ever were, the cut
 * would hold no `skipped`.
 * PLAN-061 S1's "access has shrunk" answer goes before the cut and must not reach `createOnlyView`
 * or `restoreSkipped` as a record. What the idempotency table stores stays the full result.
 */
import { keyCannotRead, type Actor } from '@surface/domain';
import {
  fieldsProblem,
  MAX_FIELDS,
  type AnyOperation,
  type FieldsProblem,
} from '@surface/operations';
import { INTERNAL_MESSAGE, type ErrorCode, type OperationError } from './errors.js';

/** Whether the actor is an API or MCP key with only Create permissions. */
function cannotRead(actor: Pick<Actor, 'apiKey'>): boolean {
  return actor.apiKey !== undefined && keyCannotRead(actor.apiKey);
}

/**
 * The reason an operation may not run for a key that can't read, or `undefined`. An operation
 * such a key can run (it has a Create permission) must list `createOnlyFields`: without them
 * there is nothing safe to return, so it fails closed. Used at step 3 and by the catalog and
 * suggestions, so the key is never told the name of an operation it can't run.
 */
export function createOnlyProblem(
  def: AnyOperation,
  actor: Pick<Actor, 'apiKey'>,
): string | undefined {
  if (!cannotRead(actor)) return undefined;
  if (def.createOnlyFields !== undefined && def.createOnlyFields.length > 0) return undefined;
  return `This API key can only create, and ${def.name} has no fields it may return, so it can't run it.`;
}

/** The fields a key that can't read may get of `def`'s result, or `undefined` for any other actor. */
function createOnlyFieldsOf(
  def: AnyOperation,
  actor: Pick<Actor, 'apiKey'>,
): readonly string[] | undefined {
  return cannotRead(actor) ? (def.createOnlyFields ?? []) : undefined;
}

/**
 * The first entry of `fields` the actor may not ask for (step 5), or `undefined`. For a key that
 * can't read, only the `createOnlyFields` are valid, and the message lists nothing else: not the
 * output's other fields, and no "did you mean" (which would name them).
 */
export function fieldsProblemFor(
  def: AnyOperation,
  actor: Pick<Actor, 'apiKey'>,
  fields: readonly string[],
): FieldsProblem | undefined {
  const allowed = createOnlyFieldsOf(def, actor);
  if (allowed === undefined) return fieldsProblem(def, fields);
  if (fields.length > MAX_FIELDS) {
    return { index: MAX_FIELDS, message: `Request at most ${MAX_FIELDS} fields.` };
  }
  const index = fields.findIndex((field) => !allowed.includes(field));
  if (index < 0) return undefined;
  return {
    index,
    message: `This API key can only get these fields of ${def.name}: ${allowed.join(', ')}. Ask for them, or leave fields out.`,
  };
}

/**
 * Cuts a loaded or fresh result to what a key that can't read may get, and drops `lastSyncId`
 * (a counter for the whole workspace, so it would show activity elsewhere). Other actors' results
 * pass through. A stored result that isn't an object becomes `{}`.
 */
export function createOnlyView(
  def: AnyOperation,
  actor: Pick<Actor, 'apiKey'>,
  answer: { readonly result: unknown; readonly lastSyncId: number | undefined },
): { readonly result: unknown; readonly lastSyncId: number | undefined } {
  const allowed = createOnlyFieldsOf(def, actor);
  if (allowed === undefined) return answer;
  const { result } = answer;
  const cut: Record<string, unknown> = {};
  if (typeof result === 'object' && result !== null && !Array.isArray(result)) {
    for (const field of allowed) {
      if (Object.hasOwn(result, field)) cut[field] = Reflect.get(result, field);
    }
  }
  return { result: cut, lastSyncId: undefined };
}

/**
 * One message per code, for errors a key that can't read gets from step 7 onwards. Typed over
 * every `ErrorCode`, so a new code fails the type check until someone writes its message here.
 * None says anything about the request's data. `CONFLICT` says the request changed nothing, which
 * holds for every way it can come from step 7 on: the handler's archived, deleted or gone checks,
 * a foreign-key race (also at COMMIT), retries that run out, and a replay whose commit fails all
 * end in a rollback, and a replay writes nothing new. The original request of a replay may have
 * worked earlier, which is why the message tells the caller to reuse its `clientMutationId`. The
 * wording is Surface's choice: SPEC-060 §5.6 fixes only "one message per code". (Its last bullet,
 * about retries after access shrinks, is a different answer: SPEC-061 Q5.)
 */
/** The `FORBIDDEN` answer of a key that can't read. The file routes use it too (SPEC-060 §5.6). */
export const KEY_FORBIDDEN_MESSAGE =
  "This API key, or the person it belongs to, isn't allowed to do this.";

const CREATE_ONLY_MESSAGES: Readonly<Record<ErrorCode, string>> = {
  INVALID_INPUT:
    "Something in this request can't be used as given. Check the names and ids in it, then try again.",
  UNAUTHENTICATED: "This API key can't be used for this request. Check that it is still valid.",
  UNKNOWN_OPERATION: "This operation doesn't exist, or this API key can't run it.",
  NOT_FOUND: "Something this request refers to wasn't found, or this API key can't see it.",
  FORBIDDEN: KEY_FORBIDDEN_MESSAGE,
  CONFLICT:
    'This request conflicts with the current state of the workspace, so it changed nothing. Check it, then try again. If you sent a clientMutationId, use the same one.',
  RATE_LIMITED: 'Too many requests. Try again later.',
  CLIENT_OUTDATED: 'This client is out of date. Update it and try again.',
  INTERNAL: INTERNAL_MESSAGE,
};

/**
 * The error such a key sees: the real code, its fixed message and the correlation id, built from
 * nothing else, so a detail added to `OperationError` later is left out until someone adds it.
 * The real error stays in the logs and metrics: the executor observes it before this runs.
 */
function fixedError(error: OperationError): OperationError {
  return {
    code: error.code,
    message: CREATE_ONLY_MESSAGES[error.code],
    correlationId: error.correlationId,
  };
}

/**
 * Where a failed call got to, so the executor can tell an error from steps 1–6 (the registry, the
 * key, the rate limit, the input and the `clientMutationId`, which keep their text) from one from
 * step 7 onwards. The same code can come from either side, so the code alone can't decide. A
 * transaction attempt starts before step 7 and reaches it once the id is claimed (or its replay
 * accepted); a retry starts over. Once reached, everything after counts: references, permission,
 * the handler, checks, the flush, a failed `record` and the commit.
 */
export class ErrorStage {
  #fromStep7 = false;

  /** A transaction attempt begins: steps 1–6 come first. */
  attempt(): void {
    this.#fromStep7 = false;
  }

  /** Step 6 is done (the id claimed, or a replay loaded and accepted): step 7 and later follow. */
  reachedStep7(): void {
    this.#fromStep7 = true;
  }

  get fromStep7(): boolean {
    return this.#fromStep7;
  }
}

/** The error the caller gets: fixed for a key that can't read when it came from step 7 onwards. */
export function errorFor(
  error: OperationError,
  actor: Pick<Actor, 'apiKey'>,
  stage: ErrorStage,
): OperationError {
  return stage.fromStep7 && cannotRead(actor) ? fixedError(error) : error;
}
