/**
 * The pure rules of safe retries for `clientMutationId` (SPEC-061 §4.7, PLAN-061 S1): the input
 * hash, the comparison of access, the order of checks for a repeated id and the fixed answer of a
 * replay after access has shrunk. Nothing here touches the database, the clock or the logger, so
 * `execute.ts` and `idempotency.ts` only gather the facts and call these functions.
 *
 * Nothing here logs, and no error or message here holds the input, its JSON or its hash.
 */
import { createHash } from 'node:crypto';
import { visibleGroups, type Actor, type Role } from '@surface/domain';
import type { AnyOperation } from '@surface/operations';
import { SurfaceError } from './errors.js';
import { narrowToKeyTeams } from './key-scope.js';

// ---------------------------------------------------------------------------------------------
// The input hash (SPEC-061 §4.7, Q6)

/** The input holds a value that has no JSON form here. The message never names a value or a key. */
export class UnhashableInputError extends Error {
  override readonly name = 'UnhashableInputError';
}

/**
 * `value` as JSON with the keys of every object in sorted order (UTF-16 code unit order), and no
 * spaces. `inputHashOf` is the only caller outside tests: never hash what this returns for an
 * input that can hold a secret (SPEC-060 AC-23).
 *
 * The rules, so that two inputs that change the data differently never give the same text:
 * - **Objects:** own, enumerable, string-keyed data properties of a plain object (`Object` or no
 *   prototype). A property whose value is `undefined` is left out, like `JSON.stringify`, because
 *   a request can't send it and a handler can't tell it from a missing key. A missing key and
 *   `null` give different text. Keys are written one by one, never through an object, so a key
 *   like `__proto__` or `constructor` is an ordinary key and can't change anything.
 * - **Arrays:** in order, so the same items in another order give different text. A hole or an
 *   `undefined` item is refused: `JSON.stringify` would write it as `null`, the same as a real one.
 * - **Numbers:** finite only. `-0` and `0` give the same text (JSON can't tell them, and neither
 *   can Postgres). `NaN` and `Infinity` are refused.
 * - **Strings:** exactly as given. No Unicode normalisation (a composed and a decomposed "é" are
 *   different text, because they are different data). A lone surrogate is escaped, so it differs
 *   from U+FFFD.
 * - **Anything else is refused:** `Date`, `bigint`, `Map`, `Set`, class instances, functions,
 *   symbols, accessors and cycles. A cycle is a value that contains itself on the path from the
 *   root; the same object used twice in different places is fine. A validated input comes from JSON, so none should appear; a
 *   future schema that returns one fails loudly (`INTERNAL`) instead of hashing something
 *   ambiguous.
 * - **Depth:** no limit. A valid input can be nested as deep as its size limit and the parser
 *   allow (`draft.save` documents are only checked for size), so refusing depth would fail valid
 *   calls. The encoder keeps its own stack and never recurses, so the call stack can't run out.
 * - **Defaults:** the input is the validated one, so a default that was filled in is part of it:
 *   a call that leaves a field out and a call that sends its default are the same change.
 */
export function canonicalJson(value: unknown): string {
  // One list of text pieces, joined once at the end, so building the text is linear. Each object
  // sorts its own keys once.
  const out: string[] = [];
  const stack: Frame[] = [];
  // The objects on the path from the root to the one being written: a cycle is one of them
  // appearing again. An object leaves the set when its frame is done, so a shared one is fine.
  const path = new Set<object>();

  const enter = (current: unknown): void => {
    if (current === null) {
      out.push('null');
      return;
    }
    switch (typeof current) {
      case 'boolean':
        out.push(current ? 'true' : 'false');
        return;
      case 'string':
        // Well-formed JSON.stringify (Node 12+) escapes lone surrogates.
        out.push(JSON.stringify(current));
        return;
      case 'number':
        if (!Number.isFinite(current)) {
          throw new UnhashableInputError('The input holds a number that is not finite.');
        }
        out.push(JSON.stringify(current));
        return;
      case 'object':
        break;
      case 'undefined':
      case 'bigint':
      case 'symbol':
      case 'function':
        throw new UnhashableInputError(
          `The input holds a ${typeof current}, which has no JSON form.`,
        );
    }
    if (path.has(current)) throw new UnhashableInputError('The input refers to itself.');
    if (Array.isArray(current)) {
      path.add(current);
      out.push('[');
      stack.push({ kind: 'array', value: current, next: 0 });
      return;
    }
    const proto: unknown = Object.getPrototypeOf(current);
    if (proto !== Object.prototype && proto !== null) {
      throw new UnhashableInputError('The input holds an object that is not plain.');
    }
    path.add(current);
    out.push('{');
    stack.push({
      kind: 'object',
      value: current,
      keys: Object.keys(current).sort(),
      next: 0,
      wrote: false,
    });
  };

  enter(value);
  while (stack.length > 0) {
    const top = stack[stack.length - 1];
    if (top === undefined) break;
    if (top.kind === 'array') {
      if (top.next >= top.value.length) {
        out.push(']');
        path.delete(top.value);
        stack.pop();
        continue;
      }
      const index = top.next;
      top.next += 1;
      if (!(index in top.value))
        throw new UnhashableInputError('The input holds a list with a gap.');
      const item: unknown = top.value[index];
      if (item === undefined) {
        throw new UnhashableInputError('The input holds a list item that is undefined.');
      }
      if (index > 0) out.push(',');
      enter(item);
      continue;
    }
    let entered = false;
    while (top.next < top.keys.length) {
      const key = top.keys[top.next];
      top.next += 1;
      if (key === undefined) continue;
      const descriptor = Object.getOwnPropertyDescriptor(top.value, key);
      if (descriptor === undefined || !('value' in descriptor)) {
        throw new UnhashableInputError('The input holds a property with an accessor.');
      }
      const member: unknown = descriptor.value;
      // A property that is `undefined` counts as missing.
      if (member === undefined) continue;
      out.push(`${top.wrote ? ',' : ''}${JSON.stringify(key)}:`);
      top.wrote = true;
      enter(member);
      entered = true;
      break;
    }
    if (!entered) {
      out.push('}');
      path.delete(top.value);
      stack.pop();
    }
  }
  return out.join('');
}

/** One array or object being written, with how far along it is. */
type Frame =
  | { readonly kind: 'array'; readonly value: readonly unknown[]; next: number }
  | {
      readonly kind: 'object';
      readonly value: object;
      readonly keys: readonly string[];
      next: number;
      wrote: boolean;
    };

/**
 * The SHA-256 of the validated input (lowercase hex, 64 characters), or `undefined` for an
 * operation that must never have one: a session-only operation, whose input can hold a password
 * (a fast hash of a password must never be stored, SPEC-061 §4.7, PLAN-060 AC-23), and any
 * operation with a `secretOutput`, which `defineOperation` already requires to be session-only.
 *
 * It takes the definition, not a flag, so the caller can't hash by mistake: there is no other
 * function that returns a hash of an input. `fields` and `maxKb` are never part of the input.
 * Throws `UnhashableInputError` for a value `canonicalJson` refuses.
 */
export function inputHashOf(
  def: Pick<AnyOperation, 'sessionOnly' | 'secretOutput'>,
  validatedInput: unknown,
): string | undefined {
  if (def.sessionOnly === true || def.secretOutput !== undefined) return undefined;
  return createHash('sha256').update(canonicalJson(validatedInput), 'utf8').digest('hex');
}

// ---------------------------------------------------------------------------------------------
// Access (SPEC-061 §4.7, Q5)

/** What an entry stores of its owner's access: the role and `visibleGroups` after key narrowing. */
export interface StoredAccess {
  readonly role: Role;
  readonly groups: readonly string[];
}

/** The same facts for the call being made now. A system actor has no role, and never gets here. */
export interface CurrentAccess {
  readonly role: Role | undefined;
  readonly groups: readonly string[];
}

/**
 * The owner's access as this call sees it: always narrowed to the key's teams first (narrowing
 * twice changes nothing, so a caller may pass the already narrowed viewer), and always with the
 * public teams, which `actor.groups` alone leaves out.
 */
export function currentAccess(actor: Actor): CurrentAccess {
  const viewer = narrowToKeyTeams(actor);
  return { role: viewer.role, groups: visibleGroups(viewer) };
}

/**
 * What to store with a new entry, or `undefined` when the actor has no role. Storing `NULL` then
 * reads back as an entry from before the upgrade, so it always counts as changed: an actor
 * without a role can't leave a result that a replay would show.
 */
export function accessToStore(actor: Actor): StoredAccess | undefined {
  const { role, groups } = currentAccess(actor);
  return role === undefined ? undefined : { role, groups };
}

/**
 * Reads the two stored columns. `undefined` means the entry has no usable access: it was stored
 * before the upgrade (both `NULL`), or by an older replica, or the columns disagree or hold
 * something unknown. All of those count as changed (Q5), so they fail closed.
 *
 * An empty list is a real answer ("could see nothing") and is not the same as `null`.
 */
export function readStoredAccess(role: unknown, groups: unknown): StoredAccess | undefined {
  if (role !== 'admin' && role !== 'member') return undefined;
  if (!Array.isArray(groups)) return undefined;
  const list: string[] = [];
  for (const group of groups as unknown[]) {
    if (typeof group !== 'string') return undefined;
    list.push(group);
  }
  return { role, groups: list };
}

/**
 * Whether access has shrunk since the entry was stored (SPEC-061 §4.7): a stored group is missing
 * now, or the owner was an Admin and no longer is. Groups that are new don't matter, and neither
 * does joining or leaving a team that stays visible. An entry with no stored access counts as
 * shrunk. Order and repeats in either list don't matter.
 */
export function accessHasShrunk(stored: StoredAccess | undefined, now: CurrentAccess): boolean {
  if (stored === undefined) return true;
  if (stored.role === 'admin' && now.role !== 'admin') return true;
  const present = new Set(now.groups);
  return stored.groups.some((group) => !present.has(group));
}

// ---------------------------------------------------------------------------------------------
// The answers

/** SPEC-061 §4.7: the fixed hint of a replay after access has shrunk. */
export const ACCESS_CHANGED_HINT =
  "This change was already processed, so don't run it again. Your access has changed since then, so the result isn't shown.";
/** Added, after a space, for every operation that declares `skips`, skipped items or not. */
export const ACCESS_CHANGED_SKIPS_HINT =
  'Some items may have been skipped. Check the ones you can see.';

/** SPEC-061 §4.7: a reused id with different input. */
export const INPUT_REUSED_MESSAGE =
  'This clientMutationId was already used with different input. Nothing was changed by this call. Use a new id for each change.';

/**
 * The whole answer of a replay after access has shrunk. It has no `result`, `lastSyncId`,
 * `skipped` or count, and nothing that was stored: the types forbid them. It must never be turned
 * into `{}`, `[]` or a record, and never pass through `createOnlyView`, `shapeOutput` or
 * `restoreSkipped`. `replayed` is sent as the `Idempotent-Replayed` header by the API.
 */
export interface AccessChangedAnswer {
  readonly ok: true;
  readonly resultOmitted: { readonly reason: 'access_changed'; readonly hint: string };
  readonly replayed: true;
  readonly result?: never;
  readonly lastSyncId?: never;
  readonly skipped?: never;
}

export function accessChangedAnswer(def: Pick<AnyOperation, 'skips'>): AccessChangedAnswer {
  return {
    ok: true,
    resultOmitted: {
      reason: 'access_changed',
      hint:
        def.skips === undefined
          ? ACCESS_CHANGED_HINT
          : `${ACCESS_CHANGED_HINT} ${ACCESS_CHANGED_SKIPS_HINT}`,
    },
    replayed: true,
  };
}

/** `INVALID_INPUT` on `clientMutationId`, SPEC-061 §4.7. */
export function inputReusedError(): SurfaceError {
  return new SurfaceError('INVALID_INPUT', INPUT_REUSED_MESSAGE, {
    issues: [{ path: ['clientMutationId'], message: INPUT_REUSED_MESSAGE }],
  });
}

// ---------------------------------------------------------------------------------------------
// The order of checks for a repeated id (SPEC-061 §4.7, steps 3 to 5)

/** What the claim found. `inputHash` and `access` are `undefined` for an entry that has none. */
export interface StoredEntry {
  readonly operation: string;
  readonly inputHash: string | undefined;
  readonly access: StoredAccess | undefined;
}

export interface RepeatFacts {
  /** The operation of this call. */
  readonly def: Pick<AnyOperation, 'name' | 'secretOutput'>;
  readonly entry: StoredEntry;
  /** `undefined` for an operation that has no hash (`inputHashOf`). */
  readonly inputHash: string | undefined;
  readonly access: CurrentAccess;
}

export type RepeatDecision =
  /** Step 3: the id belongs to another operation (SPEC-003 §9's message). */
  | { readonly kind: 'other-operation'; readonly storedOperation: string }
  /** Step 3: the same operation with other input. */
  | { readonly kind: 'different-input' }
  /** Step 4: `CONFLICT` with the operation's own text. */
  | { readonly kind: 'secret-output'; readonly message: string }
  /** Step 5: stop with the fixed answer. */
  | { readonly kind: 'access-changed' }
  /** Steps 6 and 7 follow: the cut for keys that can't read, then `fields` and `skipped`. */
  | { readonly kind: 'replay' };

/**
 * Which check ends a repeated id, in the order of SPEC-061 §4.7: a different operation, then
 * different input, then `secretOutput`, then access that has shrunk. The first that applies wins,
 * so a result is never looked at after an earlier check refused the call.
 *
 * Input is compared only when both sides have a hash. An entry from before the upgrade has none
 * and keeps today's rule (nothing is compared) until it expires; so does a session-only
 * operation, which never has one.
 */
export function decideRepeat({ def, entry, inputHash, access }: RepeatFacts): RepeatDecision {
  if (entry.operation !== def.name) {
    return { kind: 'other-operation', storedOperation: entry.operation };
  }
  if (entry.inputHash !== undefined && inputHash !== undefined && entry.inputHash !== inputHash) {
    return { kind: 'different-input' };
  }
  if (def.secretOutput !== undefined) {
    return { kind: 'secret-output', message: def.secretOutput.replayMessage };
  }
  if (accessHasShrunk(entry.access, access)) return { kind: 'access-changed' };
  return { kind: 'replay' };
}
