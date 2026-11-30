// PLAN-021 S2, SPEC-021 AC-9 (property part): a generated filter and display, with ids and names
// from {public, private-only, both, unknown, containing `:`}, passes the client check iff it
// passes the server's (two independent lookup implementations); a private-only answer equals an
// unknown answer. Leak property: `{ full: true }`.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Filter } from './filter/index.js';
import { viewScopeProblems, type ViewScope } from './view-scope.js';
import { DES, ENG, indexedLookups, scanLookups, UNKNOWN, uid } from './view-scope-world.js';
import { DEFAULT_VIEW_STATE, type ViewState } from './view-state.js';
import { idKey, labelNameKey, namedStatusKey } from './view-state-keys.js';

export type Variant = 'public' | 'private' | 'unknown';
type Kind = 'team' | 'status' | 'label';

const ID: Record<Kind, Record<Variant, string>> = {
  team: { public: ENG.id, private: DES.id, unknown: UNKNOWN.team },
  status: { public: uid(10), private: uid(15), unknown: UNKNOWN.status },
  label: { public: uid(20), private: uid(22), unknown: UNKNOWN.label },
};
const FIELD: Record<Kind, string> = { team: 'team', status: 'status', label: 'labels' };

/** Status and label names, by what the actor can see; `both` and `colon` are public here. */
const STATUS_NAME: Record<Variant | 'both' | 'colon', string> = {
  public: 'Doing',
  both: 'Review',
  colon: "Won't fix: later",
  private: 'Only DES',
  unknown: 'Nowhere',
};
const LABEL_NAME: Record<Variant | 'both' | 'colon', string> = {
  public: 'Bug',
  both: 'Shared',
  colon: 'Ticket: p2',
  private: 'Bug: p1',
  unknown: 'Gone',
};
type NameVariant = keyof typeof STATUS_NAME;

const variant = fc.constantFrom<Variant>('public', 'private', 'unknown');
const nameVariant = fc.constantFrom<NameVariant>('public', 'both', 'colon', 'private', 'unknown');
const kind = fc.constantFrom<Kind>('team', 'status', 'label');

interface Spec {
  readonly filter: readonly { kind: Kind; variants: readonly Variant[]; op: 'in' | 'neq' }[];
  readonly statusNames: readonly NameVariant[];
  readonly labelNames: readonly NameVariant[];
}

const spec: fc.Arbitrary<Spec> = fc.record({
  filter: fc.array(
    fc.record({
      kind,
      variants: fc.array(variant, { minLength: 1, maxLength: 3 }),
      op: fc.constantFrom<'in' | 'neq'>('in', 'neq'),
    }),
    { maxLength: 4 },
  ),
  statusNames: fc.array(nameVariant, { maxLength: 3 }),
  labelNames: fc.array(nameVariant, { maxLength: 3 }),
});

/** `hide`: what a private-only value turns into (the actor can't see it: unknown). */
function build(s: Spec, hide: boolean): { filter: Filter; display: ViewState } {
  const swap = (v: Variant): Variant => (hide && v === 'private' ? 'unknown' : v);
  const swapName = (v: NameVariant): NameVariant => (hide && v === 'private' ? 'unknown' : v);
  const filter: Filter = {
    and: s.filter.map((c) => ({
      field: FIELD[c.kind],
      op: c.op,
      value: c.variants.map((v) => ID[c.kind][swap(v)]),
    })),
  };
  const display = {
    ...DEFAULT_VIEW_STATE,
    hiddenColumns: {
      status: [
        ...s.filter
          .filter((c) => c.kind === 'status')
          .flatMap((c) => c.variants.map((v) => idKey(ID.status[swap(v)]))),
        ...s.statusNames.map((n) => namedStatusKey('started', STATUS_NAME[swapName(n)])),
      ],
      label: s.labelNames.map((n) => labelNameKey(LABEL_NAME[swapName(n)])),
    },
  } as ViewState;
  return { filter, display };
}

const scopes: ViewScope[] = [
  { kind: 'workspace' },
  { kind: 'personal' },
  { kind: 'team', teamId: ENG.id },
  { kind: 'team', teamId: DES.id },
];
const actors = [[], [DES.id]];

const uses = (s: Spec, v: Variant, names: NameVariant[] = [v]): boolean =>
  s.filter.some((c) => c.variants.includes(v)) ||
  s.statusNames.some((n) => names.includes(n)) ||
  s.labelNames.some((n) => names.includes(n));

describe('viewScopeProblems (properties)', () => {
  it('gives the same answer from the client and the server lookups', () => {
    fc.assert(
      fc.property(spec, (s) => {
        const { filter, display } = build(s, false);
        for (const member of actors) {
          for (const scope of scopes) {
            expect(viewScopeProblems(filter, display, scope, scanLookups(member))).toEqual(
              viewScopeProblems(filter, display, scope, indexedLookups(member)),
            );
          }
        }
      }),
      propertyParameters({ seed: 21_101, numRuns: 400 }, { full: true }),
    );
  });

  it('passes exactly when an independent model says so (workspace and personal)', () => {
    fc.assert(
      fc.property(spec, (s) => {
        const { filter, display } = build(s, false);
        for (const member of actors) {
          const inDes = member.length > 0;
          const hasUnknown = uses(s, 'unknown');
          const hasPrivate = uses(s, 'private');
          const workspace = viewScopeProblems(
            filter,
            display,
            scopes[0] as ViewScope,
            scanLookups(member),
          );
          const personal = viewScopeProblems(
            filter,
            display,
            scopes[1] as ViewScope,
            scanLookups(member),
          );
          expect(workspace.length === 0).toBe(!hasUnknown && !hasPrivate);
          expect(personal.length === 0).toBe(!hasUnknown && (inDes || !hasPrivate));
        }
      }),
      propertyParameters({ seed: 21_102, numRuns: 400 }, { full: true }),
    );
  });

  it('answers what the actor cannot see exactly like an unknown value, and never names it', () => {
    fc.assert(
      fc.property(spec, (s) => {
        const hidden = build(s, false);
        const unknown = build(s, true);
        const lookups = scanLookups([]);
        for (const scope of scopes) {
          const a = viewScopeProblems(hidden.filter, hidden.display, scope, lookups);
          const b = viewScopeProblems(unknown.filter, unknown.display, scope, lookups);
          expect(a).toEqual(b);
          const text = JSON.stringify(a);
          expect(text).not.toContain('DES');
          expect(text).not.toContain(DES.id);
          expect(text).not.toContain('Only DES');
        }
      }),
      propertyParameters({ seed: 21_103, numRuns: 400 }, { full: true }),
    );
  });
});
