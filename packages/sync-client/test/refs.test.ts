/**
 * Client reference resolvers (SPEC-003 §4, PLAN-002 S8), against fixture
 * models until PLAN-001 lands. Each case mirrors a rule of the server
 * resolvers, so a reference means the same row on both sides.
 */
import { Issue } from '@surface/domain/model';
import { describe, expect, it } from 'vitest';
import { ObjectPool } from '../src/pool.js';
import { createClientRefResolver, poolRefSource } from '../src/refs.js';
import { id } from './support/models.js';
import { REF_FIXTURE_MODELS } from './support/ref-models.js';

const ENG = id(1);
const DES = id(2);

function fixture() {
  const pool = new ObjectPool(REF_FIXTURE_MODELS);
  const load = (model: string, rows: Record<string, unknown>[]) =>
    pool.loadBase(
      model,
      rows.map((row, i) => ({
        row: { id: id(100 * (model.length + 1) + i), ...row },
        archived: false,
      })),
    );
  pool.loadBase('Team', [
    { row: { id: ENG, key: 'ENG', name: 'Engineering', private: false }, archived: false },
    { row: { id: DES, key: 'DES', name: 'Design', private: false }, archived: false },
  ]);
  load('User', [
    { email: 'ada@surface.test', name: 'Ada', displayName: 'Ada', role: 'member', active: true },
    { email: 'sam@surface.test', name: 'Sam A', displayName: 'Sam', role: 'member', active: true },
    { email: 'sam2@surface.test', name: 'Sam B', displayName: 'sam', role: 'member', active: true },
    { email: 'kim@surface.test', name: 'Kim', displayName: 'Kim', role: 'member', active: false },
    { email: 'lee@surface.test', name: 'Lee', displayName: 'Lee', role: 'member', active: true },
    { email: 'lee2@surface.test', name: 'Lee 2', displayName: 'LEE', role: 'member', active: true },
  ]);
  load('WorkflowStatus', [
    { teamId: ENG, name: 'In Progress', category: 'started' },
    { teamId: DES, name: 'In Progress', category: 'started' },
    { teamId: ENG, name: 'Done', category: 'completed' },
  ]);
  load('Label', [
    { teamId: null, parentId: null, name: 'Bug', isGroup: false },
    { teamId: ENG, parentId: null, name: 'Bug', isGroup: false },
    { teamId: null, parentId: null, name: 'Feature', isGroup: false },
    { teamId: DES, parentId: null, name: 'Polish', isGroup: false },
  ]);
  // Groups and the labels inside them (ids follow the Label rows above: 4 rows from the base).
  const base = 100 * ('Label'.length + 1);
  pool.loadBase('Label', [
    {
      row: { id: id(base + 10), teamId: ENG, parentId: null, name: 'Size', isGroup: true },
      archived: false,
    },
    {
      row: { id: id(base + 11), teamId: ENG, parentId: null, name: 'Scope', isGroup: true },
      archived: false,
    },
    {
      row: {
        id: id(base + 12),
        teamId: ENG,
        parentId: id(base + 10),
        name: 'Small',
        isGroup: false,
      },
      archived: false,
    },
    {
      row: {
        id: id(base + 13),
        teamId: ENG,
        parentId: id(base + 11),
        name: 'Small',
        isGroup: false,
      },
      archived: false,
    },
  ]);
  const me = id(500); // Ada: users get ids from 500
  const resolver = createClientRefResolver(poolRefSource(pool), () => me);
  const name = (
    type: Parameters<typeof resolver.resolve>[0],
    value: string,
    scopeTeamId?: string,
  ) => {
    const result = resolver.resolve(type, value, scopeTeamId ? { scopeTeamId } : {});
    if (result.status === 'found') return String(result.entity.key ?? result.entity.name);
    if (result.status === 'ambiguous')
      return result.candidates.map((c) => String(c.email ?? c.name));
    return result.status;
  };
  return { pool, resolver, name, me };
}

describe('client reference resolvers', () => {
  it('resolves teams by key in any case, or by id', () => {
    const { name } = fixture();
    expect(name('TeamRef', 'eng')).toBe('ENG');
    expect(name('TeamRef', DES)).toBe('DES');
    expect(name('TeamRef', 'OPS')).toBe('notFound');
    expect(name('TeamRef', 'not a key')).toBe('notFound');
  });

  it('resolves users by id, me, email or display name, active ones only', () => {
    const { name, resolver } = fixture();
    expect(name('UserRef', 'me')).toBe('Ada');
    expect(name('UserRef', 'ADA@surface.test')).toBe('Ada');
    expect(name('UserRef', 'ada')).toBe('Ada');
    expect(name('UserRef', 'Kim')).toBe('notFound');
    expect(resolver.resolve('UserRef', 'Kim', { allowInactive: true }).status).toBe('found');
  });

  it('prefers the one exact-case name, and lists candidates when that does not settle it', () => {
    const { name } = fixture();
    expect(name('UserRef', 'sam')).toBe('Sam B');
    expect(name('UserRef', 'Sam')).toBe('Sam A');
    expect(name('UserRef', 'lEE')).toEqual(['lee2@surface.test', 'lee@surface.test']);
  });

  it('resolves statuses only within the scope team', () => {
    const { name, resolver } = fixture();
    const inEng = resolver.resolve('StatusRef', 'in progress', { scopeTeamId: ENG });
    expect(inEng.status === 'found' && inEng.entity.teamId).toBe(ENG);
    expect(name('StatusRef', 'Done', DES)).toBe('notFound');
    expect(name('StatusRef', 'Done')).toBe('notFound'); // no team: like the server's "needs a team"
    if (inEng.status !== 'found') throw new Error('expected a status');
    expect(name('StatusRef', inEng.entity.id, DES)).toBe('notFound');
  });

  it("prefers the team's label, and without a team sees only workspace labels", () => {
    const { resolver, name } = fixture();
    const bug = resolver.resolve('LabelRef', 'bug', { scopeTeamId: ENG });
    expect(bug.status === 'found' && bug.entity.teamId).toBe(ENG);
    const workspaceBug = resolver.resolve('LabelRef', 'Bug');
    expect(workspaceBug.status === 'found' && workspaceBug.entity.teamId).toBe(null);
    expect(name('LabelRef', 'Feature', DES)).toBe('Feature');
    expect(name('LabelRef', 'Polish', ENG)).toBe('notFound');
    expect(name('LabelRef', 'Polish')).toBe('notFound');
  });

  it('resolves Group/Label, lists an ambiguous bare name, and an id without a team (AC-18)', () => {
    const { resolver } = fixture();
    const base = 100 * ('Label'.length + 1);
    const pick = (value: string, scopeTeamId?: string) =>
      resolver.resolve('LabelRef', value, scopeTeamId ? { scopeTeamId } : {});
    const sized = pick(' size / small ', ENG);
    expect(sized.status === 'found' && sized.entity.parentId).toBe(id(base + 10));
    const ambiguous = pick('Small', ENG);
    expect(ambiguous.status).toBe('ambiguous');
    // A team label's name without a team does not resolve; its id does.
    expect(pick('Size/Small').status).toBe('notFound');
    expect(pick(id(base + 12)).status).toBe('found');
    expect(pick('Nope/Small', ENG).status).toBe('notFound');
  });

  it('finds nothing for reference types whose models do not exist yet', () => {
    const { resolver } = fixture();
    expect(resolver.resolve('CycleRef', 'ENG-1').status).toBe('notFound');
    // The fixture syncs no Issue model, so no issue resolves.
    expect(resolver.resolve('IssueRef', 'ENG-1').status).toBe('notFound');
    const bare = createClientRefResolver(poolRefSource(new ObjectPool([])), () => undefined);
    expect(bare.resolve('TeamRef', 'ENG').status).toBe('notFound');
    expect(bare.resolve('UserRef', 'me').status).toBe('notFound');
  });

  it('never resolves an invite on the client: invites are never in the replica', () => {
    const { resolver } = fixture();
    expect(resolver.resolve('InviteRef', ENG).status).toBe('notFound');
  });

  it('never resolves a session on the client: sessions are server-side only', () => {
    const { resolver } = fixture();
    expect(resolver.resolve('SessionRef', ENG).status).toBe('notFound');
  });

  it('never resolves an API key on the client: keys are server-only (SPEC-060 §5.1)', () => {
    const { resolver } = fixture();
    expect(resolver.resolve('ApiKeyRef', ENG).status).toBe('notFound');
  });

  it('resolves no file on the client until a File model syncs', () => {
    const { resolver } = fixture();
    expect(resolver.resolve('FileRef', ENG).status).toBe('notFound');
  });

  it('follows the replica as it changes', () => {
    const { pool, name } = fixture();
    pool.applyBase([{ kind: 'delete', model: 'Team', id: DES }]);
    expect(name('TeamRef', 'DES')).toBe('notFound');
  });
});

// PLAN-011 S3, SPEC-011 §4.1 and E13: an issue by identifier (through its team's key) or id. The
// replica holds only issues the user may see, so a hidden one is not found, as on the server.
describe('client IssueRef resolution', () => {
  const ENG_42 = id(42);
  const DES_42 = id(43);
  const PENDING = id(44);

  function issues() {
    const pool = new ObjectPool([...REF_FIXTURE_MODELS, Issue]);
    pool.loadBase('Team', [
      { row: { id: ENG, key: 'ENG', name: 'Engineering', private: false }, archived: false },
      { row: { id: DES, key: 'DES', name: 'Design', private: false }, archived: false },
    ]);
    pool.loadBase('Issue', [
      { row: { id: ENG_42, teamId: ENG, number: 42, title: 'Fix login' }, archived: false },
      { row: { id: DES_42, teamId: DES, number: 42, title: 'New icons' }, archived: false },
      // Created offline: no number until its delta arrives (E2).
      { row: { id: PENDING, teamId: ENG, number: null, title: 'Draft' }, archived: false },
    ]);
    const resolver = createClientRefResolver(poolRefSource(pool), () => undefined);
    const idOf = (value: string) => {
      const result = resolver.resolve('IssueRef', value);
      return result.status === 'found' ? result.entity.id : result.status;
    };
    return { pool, idOf };
  }

  it('resolves an identifier in any case through the team key', () => {
    const { idOf } = issues();
    expect(idOf('ENG-42')).toBe(ENG_42);
    expect(idOf('eng-42')).toBe(ENG_42);
    expect(idOf('DES-42')).toBe(DES_42);
  });

  it('resolves an id, including a pending issue that has no number yet', () => {
    const { idOf } = issues();
    expect(idOf(ENG_42.toUpperCase())).toBe(ENG_42);
    expect(idOf(PENDING)).toBe(PENDING);
  });

  it('finds nothing for an unknown team, number or format', () => {
    const { idOf } = issues();
    expect(idOf('OPS-42')).toBe('notFound');
    expect(idOf('ENG-43')).toBe('notFound');
    expect(idOf('ENG-0')).toBe('notFound');
    expect(idOf('ENG 42')).toBe('notFound');
    expect(idOf(id(99))).toBe('notFound');
  });

  it('finds nothing once the issue leaves the replica', () => {
    const { pool, idOf } = issues();
    pool.applyBase([{ kind: 'delete', model: 'Issue', id: ENG_42 }]);
    expect(idOf('ENG-42')).toBe('notFound');
  });
});
