// PLAN-043 S2, SPEC-043 §4.2 (AC-12, E-6): inline files of a document or a project overview. The
// claim table of SPEC-014 §4.3 applies to each kind of owner, a copy gets the saving owner, and a
// file is read by whoever sees what owns it, with a limited key narrowed to its teams.
import type { Actor, DocNodeJSON } from '@surface/domain';
import { docFileIds } from '@surface/editor/schema';
import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { claimInlineFiles, type ClaimTarget } from '../src/files/claim.js';
import { ownerCopiesQuery, visibleFileQuery, type FileReader } from '../src/files/store.js';
import { actorFor } from './helpers.js';
import { memoryClaims } from './support/memory-claims.js';

const ADA = '01940000-0000-7000-8000-00000000ada1';
const BEN = '01940000-0000-7000-8000-00000000be01';
const ENG = '01940000-0000-7000-8000-0000000000e1';
const SEC = '01940000-0000-7000-8000-0000000000e2';
const DOC = '01940000-0000-7000-8000-0000000000d1';
const OTHER_DOC = '01940000-0000-7000-8000-0000000000d2';
const SECRET_DOC = '01940000-0000-7000-8000-0000000000d3';
const PROJECT = '01940000-0000-7000-8000-0000000000b1';

const ada: Actor = actorFor({
  id: ADA,
  memberships: [{ teamId: ENG, private: false }],
  publicTeams: [ENG],
});

function world() {
  const w = memoryClaims();
  w.addOwner(DOC, ENG);
  w.addOwner(OTHER_DOC, ENG);
  w.addOwner(PROJECT, ENG);
  w.addOwner(SECRET_DOC, SEC);
  return w;
}

const docOf = (...ids: string[]): DocNodeJSON => ({
  type: 'doc',
  content: ids.map((id) => ({ type: 'image', attrs: { src: `/files/${id}`, alt: '' } })),
});

const targets: ClaimTarget[] = [
  { kind: 'document', id: DOC },
  { kind: 'project', id: PROJECT },
];

describe('claiming the files of a document or an overview', () => {
  it.each(targets)('claims the saver’s own upload for the $kind, then keeps it', async (target) => {
    const w = world();
    const upload = await w.addFile({ id: ADA, uploaderId: ADA });
    const doc = docOf(upload.id);
    await expect(claimInlineFiles(w.store, doc, target, ada)).resolves.toBe(doc);
    expect(w.rows.get(upload.id)).toMatchObject({
      issueId: null,
      documentId: target.kind === 'document' ? DOC : null,
      projectId: target.kind === 'project' ? PROJECT : null,
    });
    await expect(claimInlineFiles(w.store, doc, target, ada)).resolves.toBe(doc);
  });

  it('copies an image pasted from one document into another, and reuses the copy (E-6)', async () => {
    const w = world();
    const owned = await w.addFile({ id: ADA, uploaderId: BEN, documentId: OTHER_DOC });
    const target = { kind: 'document', id: DOC } as const;
    const [copy] = docFileIds(await claimInlineFiles(w.store, docOf(owned.id), target, ada));
    expect(copy).not.toBe(owned.id);
    expect(w.rows.get(copy!)).toMatchObject({ documentId: DOC, storageKey: owned.storageKey });
    expect(w.rows.get(owned.id)?.documentId).toBe(OTHER_DOC);
    const [again] = docFileIds(await claimInlineFiles(w.store, docOf(owned.id), target, ada));
    expect(again).toBe(copy);
  });

  it('refuses a file of a document the saver can’t see, in the words used for no file', async () => {
    const w = world();
    const secret = await w.addFile({ id: BEN, uploaderId: BEN, documentId: SECRET_DOC });
    const target = { kind: 'document', id: DOC } as const;
    const message = (id: string) =>
      claimInlineFiles(w.store, docOf(id), target, ada).then(
        () => 'saved',
        (error: Error) => error.message,
      );
    expect(await message(secret.id)).not.toBe('saved');
    expect(await message(secret.id)).toBe(await message(ENG));
    expect(w.rows.size).toBe(1);
  });
});

describe('who reads a document’s file (SPEC-043 §4.2, §5.3)', () => {
  const compiled = (keyTeamIds: readonly string[] | null) => {
    const reader: FileReader = { userId: ADA, groups: [`team:${ENG}`], keyTeamIds };
    const query = new PgDialect().sqlToQuery(visibleFileQuery(DOC, reader));
    return { text: query.sql.replace(/\s+/g, ' '), params: query.params };
  };

  it('goes by the sync groups of the owning document or project, deleted ones included', () => {
    const { text } = compiled(null);
    expect(text).toContain('FROM documents d WHERE d.id = s.document_id AND d.sync_groups && ');
    expect(text).toContain('FROM projects p WHERE p.id = s.project_id AND p.sync_groups && ');
    expect(text).not.toContain('deleted_at');
    expect(text).not.toContain('project_teams');
  });

  it('narrows a limited key by the document’s team, or its project’s teams', () => {
    const { text, params } = compiled([ENG]);
    expect(text).toContain('d.team_id IS NULL AND d.project_id IS NULL');
    expect(text).toContain('d.team_id = ANY(');
    expect(text).toContain('kt.project_id = d.project_id');
    expect(text).toContain('pt.project_id = p.id');
    expect(params).toContainEqual([ENG]);
  });

  it('finds held copies among the owner’s own rows', () => {
    for (const [kind, column] of [
      ['document', 'c.document_id'],
      ['project', 'c.project_id'],
    ] as const) {
      const query = new PgDialect().sqlToQuery(ownerCopiesQuery({ kind, id: DOC }, ['a']));
      expect(query.sql).toContain(`${column} = `);
    }
  });
});
