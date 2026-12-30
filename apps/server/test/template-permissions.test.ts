// PLAN-044 S2 (SPEC-044 AC-2, permissions §3.2): anyone reads, members and Admins change.
import { bindPredicates, userActor, type Actor } from '@surface/domain';
import { templateCreate, templateDelete, templateList, templateUpdate } from '@surface/operations';
import { describe, expect, it } from 'vitest';
import { ids } from './template-memory.js';

const member = userActor({
  userId: ids.ana,
  role: 'member',
  memberships: [{ teamId: ids.eng, private: false }],
});
const outsider = userActor({ userId: ids.sam, role: 'member', memberships: [] });
const admin = userActor({ userId: ids.sam, role: 'admin', memberships: [] });
const refs = {
  team: { id: ids.eng, name: 'Engineering' },
  template: { id: ids.web, teamId: ids.eng },
};

const allowed = (op: typeof templateUpdate | typeof templateDelete, actor: Actor) =>
  op.permission(bindPredicates(actor).p, refs, { template: ids.web });

describe('who may use and change templates', () => {
  it('lets anyone list them', () => {
    expect(
      templateList.permission(bindPredicates(outsider).p, {}, templateList.input.parse({})),
    ).toBe(true);
  });

  it('lets members and Admins change them, nobody else', () => {
    for (const actor of [member, admin]) {
      expect(allowed(templateUpdate, actor)).toBe(true);
      expect(allowed(templateDelete, actor)).toBe(true);
      expect(
        templateCreate.permission(bindPredicates(actor).p, refs, { team: 'ENG', name: 'x' }),
      ).toBe(true);
    }
    expect(allowed(templateUpdate, outsider)).toBe(false);
    expect(allowed(templateDelete, outsider)).toBe(false);
    expect(
      templateCreate.permission(bindPredicates(outsider).p, refs, { team: 'ENG', name: 'x' }),
    ).toBe(false);
  });

  it('checks the template’s own team, not the team named beside it', () => {
    const other = { team: refs.team, template: { id: ids.web, teamId: ids.sec } };
    expect(templateUpdate.permission(bindPredicates(member).p, other, { template: ids.web })).toBe(
      false,
    );
  });
});
