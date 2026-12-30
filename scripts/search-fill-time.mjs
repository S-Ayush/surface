#!/usr/bin/env node
// PLAN-023 S6a: how long the search migration (`*_search_storage`) takes to fill the search columns and build the indexes on
// existing rows at the reference scale (100,000 issues, 500,000 comments; SPEC-023 §10 budget:
// under 2 minutes). Never part of the gate or `pnpm test:int`.
//
//   node scripts/search-fill-time.mjs <superuser-url-of-a-scratch-cluster> [issues] [comments]
//
// It creates one scratch database, applies the migrations before the search migration (found by its
// name, not its number), seeds it (scripts/lib/search-seed.mjs), times the search migration, and
// drops only that database. It refuses any host but localhost, 127.0.0.1 and ::1.
// WARNING: `localhost` can be a tunnel to a real server (an SSH forward, a port mapping, a proxy).
// The script cannot tell. Run it only against a scratch cluster that you started for this.
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_COMMENT_WORDS,
  DEFAULT_DESCRIPTION_WORDS,
  REFERENCE_COMMENTS,
  REFERENCE_ISSUES,
  applyMigrations,
  assertLocalDatabaseUrl,
  findSearchMigration,
  seedSearchScale,
} from './lib/search-seed.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const requireFromServer = createRequire(path.join(root, 'apps', 'server', 'package.json'));
const pg = requireFromServer('pg');

const [adminUrl, issuesArg, commentsArg] = process.argv.slice(2);
if (adminUrl === undefined) {
  process.stderr.write(
    'Usage: node scripts/search-fill-time.mjs <superuser-url> [issues] [comments]\n',
  );
  process.exit(2);
}
try {
  assertLocalDatabaseUrl(adminUrl);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exit(2);
}
const issues = issuesArg === undefined ? REFERENCE_ISSUES : Number(issuesArg);
const comments = commentsArg === undefined ? REFERENCE_COMMENTS : Number(commentsArg);
const migrations = path.join(root, 'apps', 'server', 'migrations');

const name = `s6a_fill_${randomBytes(4).toString('hex')}`;
const urlFor = (database) => {
  const url = new URL(adminUrl);
  url.pathname = `/${database}`;
  return url.toString();
};
const admin = new pg.Client({ connectionString: urlFor('postgres') });
await admin.connect();
try {
  // From template0 in UTF8: search needs UTF8 (D34), and a template1 in another encoding must not decide it.
  await admin.query(`CREATE DATABASE ${name} TEMPLATE template0 ENCODING 'UTF8'`);
  const client = new pg.Client({ connectionString: urlFor(name) });
  await client.connect();
  try {
    const search = findSearchMigration(migrations);
    await applyMigrations(client, migrations, (_tag, index) => index < search.index);
    const seeded = await seedSearchScale(client, { issues, comments });
    process.stdout.write(
      `texts: descriptions ${DEFAULT_DESCRIPTION_WORDS.join('-')} words, comments ${DEFAULT_COMMENT_WORDS.join('-')} words\n`,
    );
    process.stdout.write(
      `seeded ${seeded.issues} issues and ${seeded.comments} comments in ${seeded.seconds.toFixed(1)} s\n`,
    );
    await client.query('ANALYZE');
    const started = performance.now();
    await applyMigrations(client, migrations, (tag) => tag === search.tag);
    const seconds = (performance.now() - started) / 1000;
    process.stdout.write(
      `migration ${search.tag} on existing rows: ${seconds.toFixed(1)} s (budget 120 s)\n`,
    );
    const { rows } = await client.query(
      `SELECT relname, pg_size_pretty(pg_relation_size(oid)) AS size FROM pg_class
        WHERE relname IN ('issues_title_tsv_idx', 'issue_search_text_search_vector_idx',
                          'comment_search_text_search_vector_idx') ORDER BY relname`,
    );
    for (const r of rows) process.stdout.write(`  ${r.relname}: ${r.size}\n`);
  } finally {
    await client.end();
  }
} finally {
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.end();
}
