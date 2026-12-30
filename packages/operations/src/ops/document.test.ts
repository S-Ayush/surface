// PLAN-043 S3, SPEC-043 §5.3 and §6: what the document and link operations accept, and who may
// write. The server's rules are in `apps/server/test/document-handlers.test.ts`.
import type { PermissionPredicates, ResolvedRefs } from '@surface/domain';
import { describe, expect, it } from 'vitest';
import { documentCreate, documentList, documentUpdate } from './document.js';
import { resourceLinkCreate } from './resource-link.js';

/** A key limited to some teams: it reaches `any`, never all of them. */
const limited = { any: () => true, allTeamsKey: () => false } as unknown as PermissionPredicates;
const row = (teamId: string | null) =>
  ({ document: { id: 'd', teamId, projectId: null } }) as unknown as ResolvedRefs;

describe('document and link input (SPEC-043 §6)', () => {
  it('refuses two parents, and two list scopes', () => {
    expect(documentCreate.input.safeParse({ team: 'ENG', project: 'Launch' }).success).toBe(false);
    expect(documentList.input.safeParse({ team: 'ENG', workspaceOnly: true }).success).toBe(false);
    expect(documentList.input.safeParse({ team: 'ENG' }).success).toBe(true);
  });

  it('takes exactly one parent for a link, and a web address', () => {
    const url = 'https://example.com';
    expect(resourceLinkCreate.input.safeParse({ url }).success).toBe(false);
    expect(
      resourceLinkCreate.input.safeParse({ url, team: 'ENG', project: 'Launch' }).success,
    ).toBe(false);
    expect(resourceLinkCreate.input.safeParse({ url: 'file:///x', team: 'ENG' }).success).toBe(
      false,
    );
    expect(resourceLinkCreate.input.safeParse({ url, team: 'ENG' }).success).toBe(true);
  });

  it('lets a key limited to some teams write its teams’ documents, never workspace ones', () => {
    const input = documentUpdate.input.parse({ document: 'Notes' });
    expect(documentUpdate.permission(limited, row(null), input)).toBe(false);
    expect(documentUpdate.permission(limited, row('eng'), input)).toBe(true);
    expect(documentCreate.permission(limited, {}, documentCreate.input.parse({}))).toBe(false);
  });
});
