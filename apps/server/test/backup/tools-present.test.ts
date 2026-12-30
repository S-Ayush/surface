// The restore integration test needs the PostgreSQL client tools: it may skip on a laptop, never
// in CI.
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { PG_TOOLS, pgToolsPresent } from '../support/pg-tools-present.js';

const empty = mkdtempSync(path.join(tmpdir(), 'surface-no-tools-'));

describe('the PostgreSQL tools of the restore tests', () => {
  it('are found on the given PATH', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'surface-tools-'));
    for (const tool of PG_TOOLS) {
      writeFileSync(path.join(dir, tool), '#!/bin/sh\nexit 0\n');
      chmodSync(path.join(dir, tool), 0o755);
    }
    expect(pgToolsPresent({ PATH: dir, CI: 'true' })).toBe(true);
  });

  it('skip with a message on a machine without them', () => {
    const warn = vi.fn();
    expect(pgToolsPresent({ PATH: empty }, warn)).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('pg_restore'));
  });

  it('fail in CI without them', () => {
    expect(() => pgToolsPresent({ PATH: empty, CI: 'true' })).toThrow('CI must not skip');
  });
});
