// SPEC-071 AC-8: nothing but the writer and the prune job can change the audit log. Handlers may
// use `ctx.tx` on any table and the registry can't see which, so this reads the server's source.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ALL_OPERATIONS } from '@surface/operations';
import { describe, expect, it } from 'vitest';
import { SYNCED_MODELS } from '../src/sync/models.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const sources = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.ts'))
  .map((file) => ({ file, text: readFileSync(`${SRC}${file}`, 'utf8') }));

const filesWith = (pattern: RegExp) =>
  sources
    .filter(({ text }) => pattern.test(text))
    .map(({ file }) => file)
    .sort();

describe('who can write audit_log (AC-8)', () => {
  it('is the writer for inserts, the prune job for deletes, and nobody for updates', () => {
    expect(filesWith(/\.insert\(\s*auditLog\b|insert\s+into\s+"?audit_log/i)).toEqual([
      'audit/store.ts',
    ]);
    expect(filesWith(/\.delete\(\s*auditLog\b|delete\s+from\s+"?audit_log/i)).toEqual([
      'audit/prune.ts',
    ]);
    expect(
      filesWith(/\.update\(\s*auditLog\b|update\s+"?audit_log|truncate[^;`]*audit_log/i),
    ).toEqual([]);
  });

  it('keeps the table out of reach of everything else', () => {
    // A new file that names the table must be added here, with a reason.
    expect(filesWith(/\bauditLog\b|\baudit_log\b|schema\/audit\b/)).toEqual([
      'audit/prune.ts',
      'audit/store.ts',
      'db/schema/audit.ts',
      'handlers/audit/list.ts', // reads it
    ]);
  });

  it('has no operation that writes it: audit.list only reads, and it is no synced model', () => {
    expect(ALL_OPERATIONS.filter((op) => op.name.startsWith('audit.'))).toMatchObject([
      { name: 'audit.list', kind: 'query' },
    ]);
    expect(Object.keys(SYNCED_MODELS).filter((name) => /audit/i.test(name))).toEqual([]);
  });
});
