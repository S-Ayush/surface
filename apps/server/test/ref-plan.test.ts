// SPEC-003 §4: the resolver finds every reference in an input and orders scopes first.
import {
  IssueRef,
  LabelRef,
  scopedTo,
  StatusRef,
  TeamRef,
  UserRef,
  UserRefIncludingInactive,
} from '@surface/domain';
import {
  attachmentCreateFile,
  defineOperation,
  toJsonSchema,
  userUpdateProfile,
  workspaceUpdate,
} from '@surface/operations';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildPlan } from '../src/executor/refs/plan.js';
import { refPlan, RefPlanError, scopeTeamOf, valueAt } from '../src/executor/refs/resolve.js';

function op(input: z.ZodObject) {
  return defineOperation({
    name: 'debug.refs',
    kind: 'query',
    domain: 'debug',
    summary: 'Resolve references',
    description: 'Test fixture for the reference planner.',
    keywords: ['refs', 'resolve'],
    input,
    output: z.object({}),
    permission: () => true,
    destructive: false,
    examples: [],
    internal: true,
  });
}

describe('refPlan', () => {
  it('orders a scoped reference after its team, wherever the fields appear', () => {
    const plan = refPlan(op(z.object({ status: StatusRef, title: z.string(), team: TeamRef })));
    expect(plan.map((l) => [l.key, l.type, l.scope])).toEqual([
      ['team', 'TeamRef', undefined],
      ['status', 'StatusRef', 'team'],
    ]);
  });

  it('finds optional, nullable, nested and list references', () => {
    const plan = refPlan(
      op(
        z.object({
          team: TeamRef,
          assignee: UserRef.nullable().optional(),
          owner: z.object({ user: UserRefIncludingInactive }).optional(),
          labels: z.array(LabelRef).optional(),
        }),
      ),
    );
    expect(plan).toEqual([
      {
        path: ['team'],
        key: 'team',
        type: 'TeamRef',
        many: false,
        allowInactive: false,
        allowDetached: false,
      },
      {
        path: ['assignee'],
        key: 'assignee',
        type: 'UserRef',
        many: false,
        allowInactive: false,
        allowDetached: false,
      },
      {
        path: ['owner', 'user'],
        key: 'owner.user',
        type: 'UserRef',
        many: false,
        allowInactive: true,
        allowDetached: false,
      },
      {
        path: ['labels'],
        key: 'labels',
        type: 'LabelRef',
        many: true,
        allowInactive: false,
        allowDetached: false,
        scope: 'team',
        scopeType: 'TeamRef',
      },
    ]);
  });

  it('lets only attachment.createFile resolve a detached file (SPEC-014 D28)', () => {
    const allows = (def: Parameters<typeof refPlan>[0], key: string) =>
      refPlan(def).find((l) => l.key === key)?.allowDetached;
    expect(allows(attachmentCreateFile, 'file')).toBe(true);
    expect(allows(userUpdateProfile, 'avatar')).toBe(false);
    expect(allows(workspaceUpdate, 'logo')).toBe(false);
  });

  it('follows scopedTo to another TeamRef field', () => {
    const plan = refPlan(op(z.object({ toTeam: TeamRef, status: scopedTo(StatusRef, 'toTeam') })));
    expect(plan.find((l) => l.key === 'status')?.scope).toBe('toTeam');
  });

  it('resolves labels without a team field against workspace labels only', () => {
    const plan = refPlan(op(z.object({ label: LabelRef })));
    expect(plan).toEqual([
      {
        path: ['label'],
        key: 'label',
        type: 'LabelRef',
        many: false,
        allowInactive: false,
        allowDetached: false,
      },
    ]);
  });

  it('rejects a status without a team field, naming the fix', () => {
    expect(() => refPlan(op(z.object({ status: StatusRef })))).toThrow(
      new RefPlanError(
        'debug.refs: status is a StatusRef, which needs a TeamRef field "team" in the input. Add it, or point the scope elsewhere with scopedTo().',
      ),
    );
  });

  it('rejects a scope field that is not a single TeamRef', () => {
    expect(() => refPlan(op(z.object({ team: z.array(TeamRef), status: StatusRef })))).toThrow(
      /must be a single TeamRef or IssueRef/,
    );
  });

  it('refuses references it cannot resolve, so none reaches a handler unchecked', () => {
    expect(() =>
      refPlan(op(z.object({ items: z.array(z.object({ assignee: UserRef })) }))),
    ).toThrow(/is in a position the resolver does not support/);
    expect(() => refPlan(op(z.object({ who: z.union([UserRef, z.number()]) })))).toThrow(
      RefPlanError,
    );
  });

  it('finds a reference inside an object branch of a union, as view.create writes its scope (SPEC-021 §6)', () => {
    const scope = z.union([z.enum(['workspace', 'personal']), z.object({ team: TeamRef })]);
    const plan = refPlan(op(z.object({ scope })));
    expect(plan.map((l) => l.key)).toEqual(['scope.team']);
    expect(plan[0]?.path).toEqual(['scope', 'team']);
    // An optional union (view.update) too, beside a reference of its own.
    const both = refPlan(op(z.object({ user: UserRef, scope: scope.optional() })));
    expect(both.map((l) => l.key).sort()).toEqual(['scope.team', 'user']);
    // A branch the input doesn't take holds no value at that path: nothing to resolve.
    expect(valueAt({ scope: 'workspace' }, ['scope', 'team'])).toBeUndefined();
    expect(valueAt({ scope: { team: 'ENG' } }, ['scope', 'team'])).toBe('ENG');
  });

  it('refuses union branches that share a field name when it is a reference in either', () => {
    const sameRefTwice = z.union([z.object({ who: UserRef }), z.object({ who: TeamRef })]);
    expect(() => refPlan(op(z.object({ pick: sameRefTwice })))).toThrow(
      /pick\.who is a reference in one branch of a union/,
    );
    const refAndText = z.union([z.object({ team: TeamRef }), z.object({ team: z.string() })]);
    expect(() => refPlan(op(z.object({ pick: refAndText })))).toThrow(RefPlanError);
    // Branches that share a name with no reference in either are fine, and so are distinct names.
    const plain = z.union([z.object({ n: z.string() }), z.object({ n: z.number() })]);
    expect(refPlan(op(z.object({ pick: plain })))).toEqual([]);
    const distinct = z.union([z.object({ team: TeamRef }), z.object({ user: UserRef })]);
    expect(refPlan(op(z.object({ pick: distinct }))).map((l) => l.key)).toEqual([
      'pick.team',
      'pick.user',
    ]);
  });

  it("scopes a status and labels to an issue: the issue's team, not a team named elsewhere (PLAN-011 S4)", () => {
    const plan = refPlan(
      op(
        z.object({
          team: TeamRef.optional(),
          issue: IssueRef,
          status: scopedTo(StatusRef, 'issue'),
          addLabels: z.array(scopedTo(LabelRef, 'issue')),
        }),
      ),
    );
    const status = plan.find((l) => l.key === 'status');
    expect([status?.scope, status?.scopeType]).toEqual(['issue', 'IssueRef']);
    const at = (key: string) => plan.findIndex((l) => l.key === key);
    expect(at('issue')).toBeLessThan(at('status'));
    const resolved = {
      team: { id: 'team-a', key: 'ENG' },
      issue: { id: 'issue-1', teamId: 'team-b', teamKey: 'DES', number: 4 },
    };
    for (const key of ['status', 'addLabels']) {
      const location = plan.find((l) => l.key === key);
      if (!location) throw new Error(key);
      expect(scopeTeamOf(location, resolved)).toEqual({ id: 'team-b', key: 'DES' });
    }
  });

  it('caches the plan per operation', () => {
    const def = op(z.object({ team: TeamRef }));
    expect(refPlan(def)).toBe(refPlan(def));
  });
});

// Clarification of 2026-12-01 (not a user decision; SPEC-003 §4, M6's review of the union reading):
// a union with a reference in one branch is planned only when every branch is provably empty at the
// reference's path. Each case first states the JSON Schema Zod really makes (the `pickOf` lines),
// so a case can't pass because the shape isn't what its name says. NOT RUN (testing pause); a
// `pickOf` line that fails means this file's idea of Zod's output is wrong, not the planner.
describe('refPlan: unions with a reference (the proof rule)', () => {
  const pickOf = (field: z.ZodType): Record<string, unknown> => {
    const schema = toJsonSchema(z.object({ pick: field }), 'input');
    const props = schema.properties as Record<string, Record<string, unknown>> | undefined;
    return props?.['pick'] ?? {};
  };
  const plan = (field: z.ZodType) => refPlan(op(z.object({ pick: field })));
  const refused = (field: z.ZodType) => {
    expect(() => plan(field)).toThrow(RefPlanError);
  };
  const withTeam = z.object({ team: TeamRef });

  it('accepts S7a’s own union and reads the reference at pick.team', () => {
    const scope = z.union([z.enum(['workspace', 'personal']), withTeam]);
    const branches = pickOf(scope)['anyOf'] as Record<string, unknown>[];
    expect(branches.map((b) => b['type'])).toEqual(['string', 'object']);
    expect(branches[1]?.['additionalProperties']).toBeUndefined();
    expect(plan(scope).map((l) => l.key)).toEqual(['pick.team']);
  });

  it('accepts simple branches: string, number, boolean, null, array, enum and const of simple values', () => {
    const union = z.union([
      z.string(),
      z.number(),
      z.boolean(),
      z.null(),
      z.array(z.string()),
      z.literal('x'),
      z.literal(3),
      withTeam,
    ]);
    expect(plan(union).map((l) => l.key)).toEqual(['pick.team']);
  });

  it('refuses a nullable object branch (it makes a nested union)', () => {
    const union = z.union([z.string(), withTeam.nullable()]);
    expect(JSON.stringify(pickOf(union))).toContain('"anyOf"');
    refused(union);
  });

  it('refuses a looseObject, a catchall and a record branch (they take unknown keys)', () => {
    const loose = z.looseObject({ note: z.string() });
    expect(JSON.stringify(pickOf(z.union([loose, withTeam])))).toContain('"additionalProperties"');
    refused(z.union([loose, withTeam]));
    refused(z.union([z.object({ note: z.string() }).catchall(z.string()), withTeam]));
    refused(z.union([z.record(z.string(), z.string()), withTeam]));
  });

  it('refuses a branch that accepts anything (unknown, any)', () => {
    const [anything] = pickOf(z.union([z.unknown(), withTeam]))['anyOf'] as Record<
      string,
      unknown
    >[];
    expect(anything).toEqual({});
    refused(z.union([z.unknown(), withTeam]));
    refused(z.union([z.any(), withTeam]));
  });

  it('refuses an enum, a const, allOf, $ref and an empty branch that could hold an object (hand-built schemas)', () => {
    const hand = (branch: Record<string, unknown>) => ({
      type: 'object',
      properties: {
        pick: {
          anyOf: [
            branch,
            {
              type: 'object',
              properties: { team: { type: 'string', 'x-surface-ref': 'TeamRef' } },
            },
          ],
        },
      },
    });
    for (const branch of [
      { allOf: [{ type: 'string' }] },
      { $ref: '#/$defs/x' },
      { enum: [{ a: 1 }] },
      { type: 'string', enum: [{ a: 1 }] },
      { const: { a: 1 } },
      { type: 'object', additionalProperties: {} },
      { type: 'object', patternProperties: { '^x': {} } },
      {},
    ]) {
      expect(() => buildPlan('debug.refs', hand(branch) as never)).toThrow(RefPlanError);
    }
  });

  it('refuses a branch that is not a schema object (JSON Schema true or false) or has a keyword it does not know', () => {
    const hand = (branch: unknown) => ({
      type: 'object',
      properties: {
        pick: {
          anyOf: [
            branch,
            {
              type: 'object',
              properties: { team: { type: 'string', 'x-surface-ref': 'TeamRef' } },
            },
          ],
        },
      },
    });
    for (const branch of [
      true,
      false,
      { type: 'string', not: { const: 'x' } },
      { type: 'object', propertyNames: { pattern: '^a' } },
      { type: 'object', unevaluatedProperties: {} },
      { type: 'string', if: { const: 'x' } },
    ]) {
      expect(() => buildPlan('debug.refs', hand(branch) as never), JSON.stringify(branch)).toThrow(
        RefPlanError,
      );
    }
    // The safe shapes still pass, so the refusals above are about the branch.
    for (const branch of [{ type: 'string', enum: ['a', 'b'] }, { type: 'null' }]) {
      expect(buildPlan('debug.refs', hand(branch) as never).map((l) => l.key)).toEqual([
        'pick.team',
      ]);
    }
  });

  it('refuses branches that share a name at any depth when a reference is under it', () => {
    refused(z.union([z.object({ team: TeamRef }), z.object({ team: z.string() })]));
    refused(
      z.union([
        z.object({ o: z.object({ t: TeamRef }) }),
        z.object({ o: z.object({ x: z.string() }) }),
      ]),
    );
    refused(
      z.union([
        z.object({ o: z.object({ i: z.object({ t: TeamRef }) }) }),
        z.object({ o: z.string() }),
      ]),
    );
  });

  it('plans a union with no reference, and a nullable reference, as before', () => {
    const noRefs = z.union([
      z.object({ n: z.string() }),
      z.looseObject({ m: z.number() }),
      z.unknown(),
    ]);
    expect(plan(noRefs)).toEqual([]);
    const nullable = refPlan(op(z.object({ team: TeamRef.nullable(), other: UserRef.optional() })));
    expect(nullable.map((l) => [l.key, l.many])).toEqual([
      ['team', false],
      ['other', false],
    ]);
  });
});
