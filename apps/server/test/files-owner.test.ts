// PLAN-043 S1, SPEC-043 §4.2 (AC-12): a file a document or a project owns is not rubbish. Every
// statement that reads "nobody owns this file" must name all three owners; one that only looks at
// `issue_id` would delete the images of a saved document after 24 hours.
import { PgDialect } from 'drizzle-orm/pg-core';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import { cleanupCandidatesQuery, cleanupReason, pgFileTx } from '../src/files/bytes.js';
import { planClaims } from '../src/files/claim.js';
import {
  fileVisibilityBranches,
  unclaimedUsageQuery,
  type DocumentFile,
  type FileReader,
} from '../src/files/store.js';
import { attachmentAccess } from '../src/handlers/attachment/access.js';

const ADA = '01930000-0000-7000-8000-00000000ada1';
const FILE = '01930000-0000-7000-8000-0000000000f1';
const ISSUE = '01930000-0000-7000-8000-0000000000e1';
const OWNER_COLUMNS = ['issue_id', 'document_id', 'project_id'] as const;

const text = (query: { sql: string }) => query.sql.replace(/\s+/g, ' ');
const compile = (statement: Parameters<PgDialect['sqlToQuery']>[0]) =>
  text(new PgDialect().sqlToQuery(statement));

/** The statements a fake connection is sent. */
function recordingClient() {
  const statements: string[] = [];
  const client = {
    query(query: string | { text: string }) {
      statements.push((typeof query === 'string' ? query : query.text).replace(/\s+/g, ' '));
      return Promise.resolve({ rows: [] });
    },
  };
  return { client: client as unknown as PoolClient, statements };
}

describe('a file a document or project owns is claimed, not abandoned', () => {
  it('clean-up selects an unclaimed upload only when all three owners are null', () => {
    const sql = compile(cleanupCandidatesQuery(new Date(0), undefined, 10));
    for (const column of OWNER_COLUMNS) expect(sql).toContain(`f.${column} IS NULL`);
  });

  it('clean-up never calls an owned row unclaimed', () => {
    const none = { issueId: null, documentId: null, projectId: null };
    expect(cleanupReason({ purpose: 'inline', ...none })).toBe('unclaimed');
    expect(cleanupReason({ purpose: 'inline', ...none, documentId: FILE })).toBe('detached');
    expect(cleanupReason({ purpose: 'inline', ...none, projectId: FILE })).toBe('detached');
  });

  it('the upload caps count only files nobody owns', () => {
    const sql = compile(unclaimedUsageQuery(ADA));
    for (const column of OWNER_COLUMNS) expect(sql).toContain(`${column} IS NULL`);
  });

  it('only a file nobody owns is readable by its uploader alone', () => {
    const reader: FileReader = { userId: ADA, groups: ['workspace'], keyTeamIds: null };
    const [, unclaimed] = fileVisibilityBranches(reader);
    const sql = compile(unclaimed!);
    for (const column of OWNER_COLUMNS) expect(sql).toContain(`s.${column} IS NULL`);
  });

  it('a saved document can’t take over a file that is already owned', async () => {
    const { client, statements } = recordingClient();
    await pgFileTx(client).claimInline(FILE, { kind: 'issue', id: ISSUE }, ADA);
    for (const column of OWNER_COLUMNS) expect(statements[0]).toContain(`${column} IS NULL`);
  });

  it('attachment.createFile can’t take over a file a document or project owns', async () => {
    const { client, statements } = recordingClient();
    const tx: NodePgDatabase = drizzle(client, { casing: 'snake_case' });
    const access = attachmentAccess({ tx } as Parameters<typeof attachmentAccess>[0]);
    await access.claimFile(FILE, ISSUE, ADA);
    expect(statements[0]).toContain('"document_id" is null');
    expect(statements[0]).toContain('"project_id" is null');
  });

  it('a save copies an owned upload of the actor’s own instead of claiming it', () => {
    const row: DocumentFile = {
      id: FILE,
      purpose: 'inline',
      issueId: null,
      documentId: '01930000-0000-7000-8000-0000000000d1',
      projectId: null,
      uploaderId: ADA,
      name: 'a.png',
      mimeType: 'image/png',
      size: 1,
      width: null,
      height: null,
      copyable: true,
    };
    const plan = planClaims([FILE], new Map([[FILE, row]]), { kind: 'issue', id: ISSUE }, ADA);
    expect(plan).toEqual({ claims: [], kept: [], copies: [row] });
  });
});
