// SPEC-061 §4.7, AC-14 (comparing inputs, choosing what is stored) and AC-24 (replays after access
// changes), PLAN-061 S1. The rules are pure, so none of this needs Postgres. Not connected to the
// executor yet: the tests that run a repeated id through `execute` come with that step.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { propertyParameters } from '@surface/config/properties';
import { userActor, type Actor, type Role } from '@surface/domain';
import { ALL_OPERATIONS, draftSave, toJsonSchema, type AnyOperation } from '@surface/operations';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { SurfaceError } from '../src/executor/errors.js';
import {
  ACCESS_CHANGED_HINT,
  ACCESS_CHANGED_SKIPS_HINT,
  INPUT_REUSED_MESSAGE,
  UnhashableInputError,
  accessChangedAnswer,
  accessHasShrunk,
  accessToStore,
  canonicalJson,
  currentAccess,
  decideRepeat,
  inputHashOf,
  inputReusedError,
  readStoredAccess,
  type CurrentAccess,
  type StoredAccess,
} from '../src/executor/idempotency-rules.js';

const plain = { sessionOnly: undefined, secretOutput: undefined } as const;
const hashOf = (input: unknown): string => {
  const hash = inputHashOf(plain, input);
  if (hash === undefined) throw new Error('expected a hash');
  return hash;
};

/** An object whose keys are own properties, even `__proto__`, in the given order. */
function own(entries: readonly (readonly [string, unknown])[]): Record<string, unknown> {
  const object: Record<string, unknown> = {};
  for (const [key, value] of entries) {
    Object.defineProperty(object, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return object;
}

// ---------------------------------------------------------------------------------------------
describe('canonicalJson', () => {
  it('writes the keys of every object in sorted order, with no spaces', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: null } })).toBe(
      '{"a":{"c":null,"d":[1,{"y":2,"z":1}]},"b":1}',
    );
  });

  it('gives the same text whatever the key order, at every depth', () => {
    const one = own([
      [
        'x',
        own([
          ['p', 1],
          [
            'q',
            [
              own([
                ['m', 1],
                ['n', 2],
              ]),
            ],
          ],
        ]),
      ],
      ['y', 'a'],
    ]);
    const two = own([
      ['y', 'a'],
      [
        'x',
        own([
          [
            'q',
            [
              own([
                ['n', 2],
                ['m', 1],
              ]),
            ],
          ],
          ['p', 1],
        ]),
      ],
    ]);
    expect(canonicalJson(one)).toBe(canonicalJson(two));
  });

  it('keeps the order of a list: the same items in another order are another input', () => {
    expect(hashOf({ ids: ['a', 'b'] })).not.toBe(hashOf({ ids: ['b', 'a'] }));
    expect(hashOf({ ids: ['a', 'b'] })).not.toBe(hashOf({ ids: ['a', 'b', 'a'] }));
  });

  it('keeps a missing key, null, an empty list and an empty object apart', () => {
    const texts = [{}, { a: null }, { a: [] }, { a: {} }, { a: '' }, { a: 0 }, { a: false }].map(
      canonicalJson,
    );
    expect(new Set(texts).size).toBe(texts.length);
    expect(hashOf({})).not.toBe(hashOf({ a: null }));
  });

  it('treats a property that is undefined as a missing key (a request can not send it)', () => {
    expect(canonicalJson({ a: undefined, b: 1 })).toBe(canonicalJson({ b: 1 }));
  });

  it('refuses an undefined list item or a gap, which JSON.stringify would write as null', () => {
    expect(() => canonicalJson([1, undefined])).toThrow(UnhashableInputError);
    expect(() => canonicalJson(new Array<unknown>(2))).toThrow(UnhashableInputError);
    expect(() => canonicalJson(undefined)).toThrow(UnhashableInputError);
  });

  it('treats __proto__ and constructor as ordinary keys that can not change anything', () => {
    const withProto = own([['__proto__', { admin: true }]]);
    expect(canonicalJson(withProto)).toBe('{"__proto__":{"admin":true}}');
    expect(canonicalJson(withProto)).not.toBe(canonicalJson({}));
    expect(canonicalJson(own([['constructor', 1]]))).toBe('{"constructor":1}');
    expect(canonicalJson(JSON.parse('{"__proto__":{"a":1},"b":2}'))).toBe(
      '{"__proto__":{"a":1},"b":2}',
    );
    expect(hashOf(withProto)).not.toBe(hashOf(own([['__proto__', { admin: false }]])));
    // Writing the keys never goes through an object, so the prototype stays what it was.
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
  });

  it('keeps numbers exact, treats -0 as 0 and refuses what JSON can not hold', () => {
    expect(canonicalJson([1, 1.5, -2, 1e21, 0.1])).toBe('[1,1.5,-2,1e+21,0.1]');
    expect(canonicalJson(-0)).toBe(canonicalJson(0));
    for (const bad of [Number.NaN, Infinity, -Infinity]) {
      expect(() => canonicalJson({ n: bad })).toThrow(UnhashableInputError);
    }
    expect(hashOf({ n: 1 })).not.toBe(hashOf({ n: '1' }));
    expect(hashOf({ n: 1 })).not.toBe(hashOf({ n: true }));
  });

  it('does not normalise Unicode, and keeps a lone surrogate apart from U+FFFD', () => {
    expect(hashOf({ t: 'é' })).not.toBe(hashOf({ t: 'é' }));
    expect(hashOf({ t: '\ud800' })).not.toBe(hashOf({ t: '�' }));
    expect(canonicalJson('\ud800')).toBe('"\\ud800"');
    expect(canonicalJson('😀')).toBe('"😀"');
    expect(
      canonicalJson(
        own([
          ['é', 1],
          ['e', 2],
        ]),
      ),
    ).toBe('{"e":2,"é":1}');
  });

  it('refuses values that have no JSON form, without naming any value', () => {
    const cycle: Record<string, unknown> = { secret: 'hunter2' };
    cycle['self'] = cycle;
    const bad: unknown[] = [
      new Date(0),
      1n,
      Symbol('s'),
      () => 1,
      new Map(),
      new Set(),
      new (class Box {})(),
      cycle,
      {
        get a() {
          return 1;
        },
      },
    ];
    for (const value of bad) {
      let message = '';
      try {
        canonicalJson({ password: 'hunter2', value });
      } catch (error) {
        expect(error).toBeInstanceOf(UnhashableInputError);
        message = error instanceof Error ? error.message : '';
      }
      expect(message).not.toBe('');
      expect(message).not.toContain('hunter2');
      expect(message).not.toContain('password');
    }
  });

  it('refuses a value that contains itself, however deep, but accepts one used twice', () => {
    const shared = { a: 1 };
    expect(canonicalJson([shared, shared])).toBe('[{"a":1},{"a":1}]');
    expect(canonicalJson({ x: shared, y: [shared, { z: shared }] })).toBe(
      '{"x":{"a":1},"y":[{"a":1},{"z":{"a":1}}]}',
    );
    const selfList: unknown[] = [1];
    selfList.push(selfList);
    expect(() => canonicalJson(selfList)).toThrow(UnhashableInputError);
    const selfObject: Record<string, unknown> = {};
    selfObject['inner'] = { deeper: [selfObject] };
    expect(() => canonicalJson(selfObject)).toThrow(UnhashableInputError);
    // A cycle that closes 50,000 levels down is still found, and the stack does not run out.
    let tail: unknown[] = [];
    const head = tail;
    for (let i = 0; i < 50_000; i += 1) {
      const next: unknown[] = [];
      tail.push(next);
      tail = next;
    }
    tail.push(head);
    expect(() => canonicalJson(head)).toThrow(UnhashableInputError);
  });

  it('has no depth limit and never runs out of stack', () => {
    for (const levels of [300, 10_000, 200_000]) {
      const list = JSON.parse(`{"a":${'['.repeat(levels)}${']'.repeat(levels)}}`) as unknown;
      expect(canonicalJson(list)).toBe(`{"a":${'['.repeat(levels)}${']'.repeat(levels)}}`);
      const objects = JSON.parse(`${'{"k":'.repeat(levels)}1${'}'.repeat(levels)}`) as unknown;
      expect(canonicalJson(objects)).toBe(`${'{"k":'.repeat(levels)}1${'}'.repeat(levels)}`);
    }
  });

  it('handles very wide inputs (many keys, long lists) in one pass', () => {
    const wide: Record<string, unknown> = {};
    for (let i = 99_999; i >= 0; i -= 1) wide[`k${String(i)}`] = i;
    const text = canonicalJson(wide);
    expect(text.startsWith('{"k0":0,"k1":1,"k10":10,')).toBe(true);
    expect(canonicalJson(Array.from({ length: 200_000 }, (_, i) => i)).length).toBeGreaterThan(1e6);
  });
});

describe('inputHashOf', () => {
  it('is the SHA-256 of the canonical JSON, as 64 lowercase hex characters', () => {
    // sha256('{"a":1}')
    expect(hashOf({ a: 1 })).toBe(
      '015abd7f5cc57a2dd94b7590f04ad8084273905ee33ec5cebeae62276a97f862',
    );
    expect(hashOf({ a: 1 })).toMatch(/^[0-9a-f]{64}$/);
  });

  it('uses the validated input, so a default that was filled in is the same change', () => {
    expect(hashOf({ team: 'ENG', priority: 0 })).toBe(
      hashOf(
        own([
          ['priority', 0],
          ['team', 'ENG'],
        ]),
      ),
    );
  });

  it('never hashes a session-only operation or one with a secret output', () => {
    const input = { currentPassword: 'hunter2', newPassword: 'correct horse' };
    expect(inputHashOf({ sessionOnly: true, secretOutput: undefined }, input)).toBeUndefined();
    expect(
      inputHashOf({ sessionOnly: undefined, secretOutput: { replayMessage: 'x' } }, input),
    ).toBe(undefined);
    // Not even an input that could not be hashed is looked at.
    expect(inputHashOf({ sessionOnly: true, secretOutput: undefined }, 1n)).toBeUndefined();
  });

  it('returns no hash for every session-only operation in the registry, whatever the input', () => {
    const sessionOnly = ALL_OPERATIONS.filter((op) => op.sessionOnly === true);
    expect(sessionOnly.length).toBeGreaterThan(0);
    for (const op of sessionOnly) expect(inputHashOf(op, { password: 'hunter2' })).toBeUndefined();
    for (const op of ALL_OPERATIONS.filter((o) => o.secretOutput !== undefined)) {
      expect(op.sessionOnly).toBe(true);
    }
  });

  it('has no field named like a secret on an operation that is hashed (by name only, PLAN-060 AC-23)', () => {
    // A field that looks like a secret on an operation that is not session-only would be hashed
    // with a fast hash. Make such an operation session-only (or rename the field) to fix this.
    // A name check can't find every secret: it only catches input fields that are named like one.
    const secretLooking = /pass(word|phrase)?|secret|token|credential|apikey/i;
    const offenders: string[] = [];
    for (const op of ALL_OPERATIONS) {
      if (op.sessionOnly === true) continue;
      const names = new Set<string>();
      const walk = (node: unknown): void => {
        if (typeof node !== 'object' || node === null) return;
        for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
          if (key === 'properties' && typeof child === 'object' && child !== null) {
            for (const name of Object.keys(child)) names.add(name);
          }
          walk(child);
        }
      };
      walk(toJsonSchema(op.input, 'input'));
      for (const name of names) if (secretLooking.test(name)) offenders.push(`${op.name}.${name}`);
    }
    expect(offenders).toEqual([]);
  });

  it('keeps canonicalJson inside this module: no other file in src uses it', () => {
    // It writes JSON, not a hash, so execute.ts may call inputHashOf. This does not prove that
    // nothing else hashes an input: it only catches the one helper that makes it easy.
    const dir = join(import.meta.dirname, '..', 'src');
    const files: string[] = [];
    const walk = (path: string): void => {
      for (const entry of readdirSync(path, { withFileTypes: true })) {
        const full = join(path, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.ts')) files.push(full);
      }
    };
    walk(dir);
    const users = files
      // By import path: `@surface/operations` has a `canonicalJson` of its own, for view settings.
      .filter((file) =>
        /function canonicalJson|canonicalJson[^;]*idempotency-rules/.test(
          readFileSync(file, 'utf8'),
        ),
      )
      .map((file) => file.slice(dir.length + 1));
    expect(users).toEqual(['executor/idempotency-rules.ts']);
  });
});

describe('canonicalJson properties', () => {
  const keyArb = fc.constantFrom('a', 'b', '__proto__', 'constructor', 'é', 'é', '');
  const valueArb: fc.Arbitrary<unknown> = fc.letrec<{ value: unknown }>((tie) => ({
    value: fc.oneof(
      { depthSize: 'small', maxDepth: 3 },
      fc.constant(null),
      fc.boolean(),
      fc.integer({ min: -3, max: 3 }),
      fc.constantFrom('', 'a', 'b', '\ud800', '�'),
      fc.array(tie('value'), { maxLength: 3 }),
      fc
        .uniqueArray(fc.tuple(keyArb, tie('value')), { selector: ([key]) => key, maxLength: 3 })
        .map((entries) => own(entries)),
    ),
  })).value;

  /** The same value with every object's keys in another order. */
  function shuffled(value: unknown, seed: number): unknown {
    if (Array.isArray(value)) return value.map((item: unknown) => shuffled(item, seed + 1));
    if (typeof value === 'object' && value !== null) {
      const entries = Object.entries(value).map(
        ([key, child]) => [key, shuffled(child, seed + 1)] as const,
      );
      entries.sort(
        (a, b) =>
          ((a[0].length * 31 + seed) % 7) - ((b[0].length * 31 + seed) % 7) ||
          b[0].localeCompare(a[0]),
      );
      return own(entries);
    }
    return value;
  }

  function same(a: unknown, b: unknown): boolean {
    if (Array.isArray(a) || Array.isArray(b)) {
      return (
        Array.isArray(a) &&
        Array.isArray(b) &&
        a.length === b.length &&
        a.every((x: unknown, i) => same(x, b[i]))
      );
    }
    if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
      const keys = Object.keys(a);
      return (
        keys.length === Object.keys(b).length &&
        keys.every((key) => Object.hasOwn(b, key) && same(Reflect.get(a, key), Reflect.get(b, key)))
      );
    }
    return Object.is(a, b);
  }

  it('does not depend on key order', () => {
    fc.assert(
      fc.property(valueArb, fc.nat(50), (value, seed) => {
        expect(canonicalJson(shuffled(value, seed))).toBe(canonicalJson(value));
      }),
      propertyParameters({ seed: 61_101, numRuns: 400 }, { full: true }),
    );
  });

  it('gives different text to inputs that are different (it can not merge two changes)', () => {
    fc.assert(
      fc.property(valueArb, valueArb, (a, b) => {
        if (same(a, b)) expect(canonicalJson(a)).toBe(canonicalJson(b));
        else expect(canonicalJson(a)).not.toBe(canonicalJson(b));
      }),
      propertyParameters({ seed: 61_102, numRuns: 600 }, { full: true }),
    );
  });

  /** The simple recursive version the iterative encoder must agree with. */
  function reference(value: unknown, open: object[] = []): string {
    if (value === null) return 'null';
    if (typeof value === 'boolean' || typeof value === 'number') return JSON.stringify(value);
    if (typeof value === 'string') return JSON.stringify(value);
    if (typeof value !== 'object') throw new UnhashableInputError('x');
    if (open.includes(value)) throw new UnhashableInputError('cycle');
    const here = [...open, value];
    if (Array.isArray(value))
      return `[${value.map((item: unknown) => reference(item, here)).join(',')}]`;
    const members = Object.keys(value)
      .sort()
      .flatMap((key) => {
        const member: unknown = Reflect.get(value, key);
        return member === undefined ? [] : [`${JSON.stringify(key)}:${reference(member, here)}`];
      });
    return `{${members.join(',')}}`;
  }

  it('gives the text of a simple recursive version, at ordinary depths', () => {
    fc.assert(
      fc.property(valueArb, (value) => {
        expect(canonicalJson(value)).toBe(reference(value));
      }),
      propertyParameters({ seed: 61_108, numRuns: 600 }, { full: true }),
    );
  });

  it('agrees with the recursive version on shared objects, and on a cycle on the path', () => {
    fc.assert(
      fc.property(valueArb, valueArb, fc.boolean(), (a, b, cycle) => {
        // `shared` appears twice, in different places; with `cycle`, it also contains itself.
        const shared: Record<string, unknown> = own([['v', a]]);
        if (cycle) shared['self'] = [b, shared];
        const root = [shared, own([['again', shared]]), b];
        const expected = (): string => reference(root);
        if (cycle) {
          expect(() => canonicalJson(root)).toThrow(UnhashableInputError);
          expect(expected).toThrow(UnhashableInputError);
        } else {
          expect(canonicalJson(root)).toBe(expected());
        }
      }),
      propertyParameters({ seed: 61_109, numRuns: 300 }, { full: true }),
    );
  });

  it('reads back as the same input (the text is valid JSON that holds every key)', () => {
    fc.assert(
      fc.property(valueArb, (value) => {
        const parsed: unknown = JSON.parse(canonicalJson(value));
        expect(same(parsed, value)).toBe(true);
      }),
      propertyParameters({ seed: 61_103, numRuns: 300 }, { full: true }),
    );
  });
});

// ---------------------------------------------------------------------------------------------
describe('access has shrunk (SPEC-061 §4.7, Q5, AC-24)', () => {
  const stored = (role: Role, groups: string[]): StoredAccess => ({ role, groups });
  const now = (role: Role | undefined, groups: string[]): CurrentAccess => ({ role, groups });

  it('is false when every stored group is still there, whatever else was added', () => {
    expect(
      accessHasShrunk(
        stored('member', ['workspace', 'user:u1']),
        now('member', ['user:u1', 'workspace', 'team:new']),
      ),
    ).toBe(false);
  });

  it('is true when one stored group is missing now', () => {
    expect(
      accessHasShrunk(stored('member', ['workspace', 'team:t1']), now('member', ['workspace'])),
    ).toBe(true);
  });

  it('is true for a former Admin, and false for a member who became an Admin', () => {
    expect(accessHasShrunk(stored('admin', ['workspace']), now('member', ['workspace']))).toBe(
      true,
    );
    expect(accessHasShrunk(stored('admin', ['workspace']), now(undefined, ['workspace']))).toBe(
      true,
    );
    expect(accessHasShrunk(stored('admin', ['workspace']), now('admin', ['workspace']))).toBe(
      false,
    );
    expect(accessHasShrunk(stored('member', ['workspace']), now('admin', ['workspace']))).toBe(
      false,
    );
  });

  it('counts an entry with no stored access (before the upgrade) as shrunk, an empty list as a real answer', () => {
    expect(accessHasShrunk(undefined, now('admin', ['workspace']))).toBe(true);
    expect(accessHasShrunk(undefined, now('member', []))).toBe(true);
    expect(accessHasShrunk(stored('member', []), now('member', []))).toBe(false);
    expect(accessHasShrunk(stored('member', []), now('member', ['workspace']))).toBe(false);
    expect(accessHasShrunk(stored('member', ['workspace']), now('member', []))).toBe(true);
  });

  it('reads the stored columns, failing closed on anything unusable', () => {
    expect(readStoredAccess('member', [])).toEqual({ role: 'member', groups: [] });
    expect(readStoredAccess('admin', ['workspace'])).toEqual({
      role: 'admin',
      groups: ['workspace'],
    });
    for (const [role, groups] of [
      [null, null],
      ['member', null],
      [null, ['workspace']],
      ['owner', ['workspace']],
      ['', []],
      ['member', 'workspace'],
      ['member', ['workspace', 1]],
      [undefined, undefined],
    ] as const) {
      expect(readStoredAccess(role, groups)).toBeUndefined();
    }
  });

  describe('with real actors', () => {
    const actor = (over: {
      role?: Role;
      private?: string[];
      publicTeams?: string[];
      keyTeams?: string[] | null;
      user?: string;
    }): Actor =>
      userActor({
        userId: over.user ?? 'u1',
        role: over.role ?? 'member',
        memberships: (over.private ?? []).map((teamId) => ({ teamId, private: true })),
        publicTeams: over.publicTeams ?? [],
        ...(over.keyTeams === undefined
          ? {}
          : {
              via: {
                kind: 'api' as const,
                apiKey: {
                  id: 'k1',
                  permissions: null,
                  teamIds: over.keyTeams,
                  allowDestructive: false,
                },
              },
            }),
      });
    const shrunk = (before: Actor, after: Actor): boolean =>
      accessHasShrunk(accessToStore(before), currentAccess(after));

    it('stores public teams too, which actor.groups alone leaves out', () => {
      expect(accessToStore(actor({ publicTeams: ['t9'] }))?.groups).toContain('team:t9');
    });

    it('catches a public team that became private for someone outside it (E22)', () => {
      expect(shrunk(actor({ publicTeams: ['t9'] }), actor({}))).toBe(true);
      // A member of the team still sees it through their own groups.
      expect(shrunk(actor({ publicTeams: ['t9'] }), actor({ private: ['t9'] }))).toBe(false);
    });

    it('catches someone who left a private team, and ignores a team they joined', () => {
      expect(shrunk(actor({ private: ['t1'] }), actor({}))).toBe(true);
      expect(shrunk(actor({}), actor({ private: ['t1'] }))).toBe(false);
    });

    it('compares after key narrowing, so a key that lost a team is caught and one that gained is not', () => {
      const wide = actor({ publicTeams: ['t1', 't2'], keyTeams: ['t1', 't2'] });
      const narrow = actor({ publicTeams: ['t1', 't2'], keyTeams: ['t1'] });
      expect(accessToStore(narrow)?.groups).not.toContain('team:t2');
      expect(shrunk(wide, narrow)).toBe(true);
      expect(shrunk(narrow, wide)).toBe(false);
      expect(shrunk(wide, actor({ publicTeams: ['t1', 't2'], keyTeams: [] }))).toBe(true);
    });

    it('catches a former Admin', () => {
      expect(shrunk(actor({ role: 'admin' }), actor({ role: 'member' }))).toBe(true);
    });

    it('stores nothing for an actor with no role, which then always counts as shrunk', () => {
      const noRole: Actor = { kind: 'api', groups: ['workspace'], publicTeams: [], memberOf: [] };
      expect(accessToStore(noRole)).toBeUndefined();
    });

    it('gives the same answer for an already narrowed actor (narrowing twice changes nothing)', () => {
      const key = actor({ publicTeams: ['t1', 't2'], private: ['t3'], keyTeams: ['t1'] });
      expect(currentAccess(key)).toEqual(currentAccess({ ...key }));
    });
  });

  const groupArb = fc.constantFrom('workspace', 'user:u1', 'team:a', 'team:b', 'team:c', 'team:d');
  const roleArb = fc.constantFrom<Role>('admin', 'member');
  const listArb = fc.array(groupArb, { maxLength: 6 });
  const storedArb = fc.option(fc.record({ role: roleArb, groups: listArb }), { nil: undefined });
  const nowArb = fc.record({ role: fc.option(roleArb, { nil: undefined }), groups: listArb });

  it('is true exactly when an entry has no access, a stored group is missing, or an Admin lost the role', () => {
    fc.assert(
      fc.property(storedArb, nowArb, (before, after) => {
        const model =
          before === undefined ||
          (before.role === 'admin' && after.role !== 'admin') ||
          before.groups.some((group) => !after.groups.includes(group));
        expect(accessHasShrunk(before, after)).toBe(model);
      }),
      propertyParameters({ seed: 61_104, numRuns: 500 }, { full: true }),
    );
  });

  it('never gets less shrunk when a group is removed, and never more when one is added', () => {
    fc.assert(
      fc.property(storedArb, nowArb, groupArb, (before, after, group) => {
        const added = { ...after, groups: [...after.groups, group] };
        if (!accessHasShrunk(before, after)) expect(accessHasShrunk(before, added)).toBe(false);
        const removed = { ...after, groups: after.groups.filter((g) => g !== group) };
        if (accessHasShrunk(before, after)) expect(accessHasShrunk(before, removed)).toBe(true);
        // Order and repeats do not matter.
        const reordered = { ...after, groups: [...after.groups, ...after.groups].reverse() };
        expect(accessHasShrunk(before, reordered)).toBe(accessHasShrunk(before, after));
      }),
      propertyParameters({ seed: 61_105, numRuns: 500 }, { full: true }),
    );
  });

  it('is never shrunk when nothing changed, for any entry that has access', () => {
    fc.assert(
      fc.property(roleArb, listArb, (role, groups) => {
        expect(accessHasShrunk({ role, groups }, { role, groups })).toBe(false);
      }),
      propertyParameters({ seed: 61_106, numRuns: 200 }, { full: true }),
    );
  });
});

// ---------------------------------------------------------------------------------------------
describe('the answer after access has shrunk', () => {
  const noSkips: Pick<AnyOperation, 'skips'> = {};
  const withSkips: Pick<AnyOperation, 'skips'> = { skips: { inputKey: 'issues' } };

  it('has the exact texts of SPEC-061 §4.7', () => {
    expect(ACCESS_CHANGED_HINT).toBe(
      "This change was already processed, so don't run it again. Your access has changed since then, so the result isn't shown.",
    );
    expect(ACCESS_CHANGED_SKIPS_HINT).toBe(
      'Some items may have been skipped. Check the ones you can see.',
    );
    expect(INPUT_REUSED_MESSAGE).toBe(
      'This clientMutationId was already used with different input. Nothing was changed by this call. Use a new id for each change.',
    );
  });

  it('is exactly ok, resultOmitted and replayed, with no result, lastSyncId, skipped or count', () => {
    expect(accessChangedAnswer(noSkips)).toEqual({
      ok: true,
      resultOmitted: { reason: 'access_changed', hint: ACCESS_CHANGED_HINT },
      replayed: true,
    });
    for (const def of [noSkips, withSkips]) {
      const answer = accessChangedAnswer(def);
      expect(Object.keys(answer).sort()).toEqual(['ok', 'replayed', 'resultOmitted']);
      expect(Object.keys(answer.resultOmitted).sort()).toEqual(['hint', 'reason']);
      const text = JSON.stringify(answer);
      for (const word of [
        '"result"',
        'lastSyncId',
        'skipped"',
        'skippedTotal',
        'skippedOmitted',
        '[]',
        '{}',
      ]) {
        expect(text).not.toContain(word);
      }
    }
  });

  it('adds the second sentence for every operation that declares skips, and only for those', () => {
    expect(accessChangedAnswer(withSkips).resultOmitted.hint).toBe(
      `${ACCESS_CHANGED_HINT} ${ACCESS_CHANGED_SKIPS_HINT}`,
    );
    expect(accessChangedAnswer(noSkips).resultOmitted.hint).not.toContain('skipped');
    const declared = ALL_OPERATIONS.filter((op) => op.skips !== undefined);
    for (const op of declared) {
      expect(accessChangedAnswer(op).resultOmitted.hint).toContain(ACCESS_CHANGED_SKIPS_HINT);
    }
  });

  it('is the same for every operation with the same skips setting (it reveals nothing about the call)', () => {
    const plainOps = ALL_OPERATIONS.filter((op) => op.skips === undefined);
    const first = JSON.stringify(accessChangedAnswer(plainOps[0] ?? noSkips));
    for (const op of plainOps) expect(JSON.stringify(accessChangedAnswer(op))).toBe(first);
  });

  it('refuses a reused id as INVALID_INPUT on clientMutationId', () => {
    const error = inputReusedError();
    expect(error).toBeInstanceOf(SurfaceError);
    expect(error.code).toBe('INVALID_INPUT');
    expect(error.details.issues).toEqual([
      { path: ['clientMutationId'], message: INPUT_REUSED_MESSAGE },
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
describe('the order of checks for a repeated id (SPEC-061 §4.7, steps 3 to 5)', () => {
  const OP = 'issue.update';
  const ok: CurrentAccess = { role: 'member', groups: ['workspace', 'team:a'] };
  const lost: CurrentAccess = { role: 'member', groups: ['workspace'] };
  const access: StoredAccess = { role: 'member', groups: ['workspace', 'team:a'] };

  const arb = fc.record({
    sameOperation: fc.boolean(),
    // 'none': an entry from before the upgrade, or a session-only operation.
    hashes: fc.constantFrom('same', 'different', 'entryNone', 'callNone', 'bothNone'),
    secret: fc.boolean(),
    storedAccess: fc.constantFrom('same', 'shrunk', 'unknown'),
  });

  it('applies the first check that fits: operation, input, secretOutput, access, then replay', () => {
    fc.assert(
      fc.property(arb, (c) => {
        const decision = decideRepeat({
          def: {
            name: OP,
            ...(c.secret ? { secretOutput: { replayMessage: 'Create a new one.' } } : {}),
          },
          entry: {
            operation: c.sameOperation ? OP : 'issue.create',
            inputHash:
              c.hashes === 'entryNone' || c.hashes === 'bothNone' ? undefined : 'a'.repeat(64),
            access: c.storedAccess === 'unknown' ? undefined : access,
          },
          inputHash:
            c.hashes === 'callNone' || c.hashes === 'bothNone'
              ? undefined
              : c.hashes === 'different'
                ? 'b'.repeat(64)
                : 'a'.repeat(64),
          access: c.storedAccess === 'shrunk' ? lost : ok,
        });
        const expected = !c.sameOperation
          ? 'other-operation'
          : c.hashes === 'different'
            ? 'different-input'
            : c.secret
              ? 'secret-output'
              : c.storedAccess !== 'same'
                ? 'access-changed'
                : 'replay';
        expect(decision.kind).toBe(expected);
      }),
      propertyParameters({ seed: 61_107, numRuns: 200 }, { full: true }),
    );
  });

  const base = {
    def: { name: OP },
    entry: { operation: OP, inputHash: 'a'.repeat(64), access },
    inputHash: 'a'.repeat(64),
    access: ok,
  } as const;

  it('replays the same operation, input and access', () => {
    expect(decideRepeat(base)).toEqual({ kind: 'replay' });
  });

  it('names the stored operation when the id belongs to another one', () => {
    expect(
      decideRepeat({ ...base, entry: { ...base.entry, operation: 'comment.create' } }),
    ).toEqual({
      kind: 'other-operation',
      storedOperation: 'comment.create',
    });
  });

  it('refuses different input even when access has also shrunk (no result is looked at first)', () => {
    expect(decideRepeat({ ...base, inputHash: 'b'.repeat(64), access: lost }).kind).toBe(
      'different-input',
    );
  });

  it('keeps the old rule for an entry with no hash: the input is not compared', () => {
    const old = { ...base, entry: { operation: OP, inputHash: undefined, access: undefined } };
    expect(decideRepeat(old).kind).toBe('access-changed');
    expect(decideRepeat({ ...old, inputHash: 'b'.repeat(64) }).kind).toBe('access-changed');
  });

  it('keeps the old rule for a session-only operation: no hash on either side, access still checked', () => {
    const session = {
      ...base,
      entry: { ...base.entry, inputHash: undefined },
      inputHash: undefined,
    };
    expect(decideRepeat(session).kind).toBe('replay');
    expect(decideRepeat({ ...session, access: lost }).kind).toBe('access-changed');
  });

  it('answers a secret output with its own message before looking at access', () => {
    const secret = {
      ...base,
      def: { name: OP, secretOutput: { replayMessage: 'Create a new link.' } },
    };
    expect(decideRepeat({ ...secret, access: lost })).toEqual({
      kind: 'secret-output',
      message: 'Create a new link.',
    });
  });
});

// ---------------------------------------------------------------------------------------------
describe('a valid input is never refused because it is deep (draft.save is not session-only)', () => {
  const nest = (levels: number): string =>
    `{"type":"doc","content":${'['.repeat(levels)}${']'.repeat(levels)}}`;
  const commentDraft = (doc: unknown): unknown => ({
    kind: 'comment',
    issueId: '0192f0c1-7e5a-7b3c-9d4e-1f2a3b4c5d6f',
    data: { text: doc },
  });
  const composerDraft = (doc: unknown): unknown => ({
    kind: 'composer',
    teamId: '0192f0c1-7e5a-7b3c-9d4e-1f2a3b4c5d6e',
    data: {
      title: 't',
      description: doc,
      statusId: null,
      priority: 0,
      assigneeId: null,
      labelIds: [],
      estimate: null,
      dueDate: null,
    },
  });

  // Real parser: JSON.parse, the draft.save input schema (loose document, `docJsonBytes` size
  // check), then the hash. The parser itself stops near 5,900 levels (`docJsonBytes` uses
  // JSON.stringify, which runs out of stack), so these depths are all inputs `draft.save` accepts.
  it.each([300, 1_000, 3_000, 5_000])(
    'hashes a comment and a composer draft that hold a document %i levels deep',
    (levels) => {
      for (const make of [commentDraft, composerDraft]) {
        const parsed = draftSave.input.safeParse(make(JSON.parse(nest(levels))));
        expect(parsed.success).toBe(true);
        if (!parsed.success) continue;
        expect(inputHashOf(draftSave, parsed.data)).toMatch(/^[0-9a-f]{64}$/);
      }
    },
  );
});
