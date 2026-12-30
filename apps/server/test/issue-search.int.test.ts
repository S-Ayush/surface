// PLAN-023 S6a: the Postgres facts SPEC-023 relies on (checks 1, 2, 4, 5, 6 of the plan's
// "Checks the plan adds"). One of M2's testing exceptions (SPEC-023 D2). S7 and later slices add
// their own describe blocks to this file.
//
// The measured values are printed at the end (`process.stdout`) and copied into the plan's
// "As built". A result that differs from the spec's claim fails its test: the slice then stops
// and reports the value (it never picks a new rule).
import { randomUUID } from 'node:crypto';
import { propertyParameters } from '@surface/config/properties';
import { SEARCH_CASES, type SearchCase } from '@surface/domain';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executorHarness, testExecutor, type ExecutorHarness } from './executor.js';
import { actorFor } from './helpers.js';
import { uuidv7 } from '../src/db/uuidv7.js';
import { checkServerEncoding } from '../src/db/checks.js';
import { loadMigrations, migrate } from '../src/db/migrate.js';
import { prepareDatabase } from '../src/db/prepare.js';
import { createPool } from '../src/db/pool.js';
import {
  COMMENT_TSVECTOR_SQL,
  DESCRIPTION_TSVECTOR_SQL,
  SEARCH_TEXT_CUT_CHARS,
  SEARCH_TEXT_MAX_BYTES,
  TITLE_TSVECTOR_SQL,
} from '../src/db/search-sql.js';
import { StartupError } from '../src/startup-error.js';
import {
  createTestDatabase,
  silentLog as log,
  testDatabaseUrl,
  withAdmin,
  type TestDatabase,
} from './db.js';
import pg from 'pg';

let db: TestDatabase;
const report: string[] = [];
const note = (line: string) => report.push(line);

beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db.drop();
  process.stdout.write(`\n[PLAN-023 S6a measured]\n${report.join('\n')}\n`);
});

/** Runs one statement on a client that also collects the server's notices. */
async function withNotices<T>(
  fn: (query: (sql: string, params?: unknown[]) => Promise<pg.QueryResult>) => Promise<T>,
): Promise<{ result: T; notices: string[] }> {
  const client = await db.pool.connect();
  const notices: string[] = [];
  const onNotice = (n: { message?: string }) => notices.push(n.message ?? '');
  client.on('notice', onNotice);
  try {
    return { result: await fn((sql, params) => client.query(sql, params)), notices };
  } finally {
    client.off('notice', onNotice);
    client.release();
  }
}

async function scalar<T>(sql: string, params: unknown[] = []): Promise<T> {
  const { rows } = await db.pool.query<{ v: T }>(sql, params);
  return (rows[0] as { v: T }).v;
}

describe('Postgres behaviour SPEC-023 relies on', () => {
  describe('check 1: stop words in a prefix term (E6, E56, AC-42)', () => {
    const terms = ['the', 'th', 'a', 'i', 'o', 'of', 'an', 'theory'];

    it.each(terms)('records what to_tsquery gives for %s:*', async (term) => {
      const { result, notices } = await withNotices(async (q) => {
        const { rows } = await q(
          `SELECT to_tsquery('english'::regconfig, $1::text || ':*')::text AS q,
                  numnode(to_tsquery('english'::regconfig, $1::text || ':*')) AS n`,
          [term],
        );
        return rows[0] as { q: string; n: number };
      });
      note(
        `check 1  ${term}:*  tsquery=${JSON.stringify(result.q)} numnode=${result.n} notices=${JSON.stringify(notices)}`,
      );
      if (term === 'the') {
        // E56: `the:*` gives no term.
        expect(result.n).toBe(0);
        expect(result.q).toBe('');
        expect(notices.join(' ')).toMatch(/only stop words/);
      }
      if (term === 'theory') expect(result.n).toBeGreaterThan(0);
    });

    it("drops a stop-word prefix when it is joined with &&: 'login' && the:* is 'login'", async () => {
      const q = await scalar<string>(
        `SELECT ('login'::tsquery && to_tsquery('english'::regconfig, 'the:*'))::text AS v`,
      );
      note(`check 1  'login' && the:* = ${JSON.stringify(q)}`);
      expect(q).toBe("'login'");
    });

    it('the pg client surfaces the stop-word notice as a notice event, not as an error', async () => {
      const { notices } = await withNotices((q) => q(`SELECT to_tsquery('english', 'the:*')`));
      expect(notices.length).toBeGreaterThan(0);
    });
  });

  describe('check 2: how half-typed words stem (D31, E53, E54, E55)', () => {
    const text = 'running generation postgraduate crash redirect authentication configuration';
    const prefixes = [
      'runnin',
      'generatio',
      'postgres',
      'crashes',
      'redir',
      'authenticat',
      'configurati',
    ];

    it.each(prefixes)('records %s:* against the sample text', async (word) => {
      const row = (
        await db.pool.query<{ q: string; hit: boolean }>(
          `SELECT to_tsquery('english'::regconfig, $1::text || ':*')::text AS q,
                  to_tsvector('english'::regconfig, $2::text) @@
                    to_tsquery('english'::regconfig, $1::text || ':*') AS hit`,
          [word, text],
        )
      ).rows[0] as { q: string; hit: boolean };
      note(`check 2  ${word}:*  tsquery=${row.q} matches=${row.hit}`);
      if (word === 'runnin') expect(row.hit).toBe(false);
      if (word === 'generatio') expect(row.hit).toBe(false);
      if (word === 'crashes') expect(row.q).toBe("'crash':*");
      if (word === 'postgres') {
        expect(row.q).toBe("'postgr':*");
        expect(row.hit).toBe(true);
      }
    });

    it('the stored text is stems: running is run and generation is generat', async () => {
      const v = await scalar<string>(
        `SELECT to_tsvector('english'::regconfig, 'running generation')::text AS v`,
      );
      note(`check 2  to_tsvector('running generation') = ${v}`);
      expect(v).toBe("'generat':2 'run':1");
    });
  });

  describe('check 4: letters in any script and combining marks (D22, D34)', () => {
    const samples: Record<string, string> = {
      'M\u00fcller NFC': 'M\u00fcller',
      'M\u00fcller NFD': 'Mu\u0308ller',
      'r\u00e9sum\u00e9 NFC': 'r\u00e9sum\u00e9',
      'r\u00e9sum\u00e9 NFD': 're\u0301sume\u0301',
      '\u0939\u093f\u0928\u094d\u0926\u0940': '\u0939\u093f\u0928\u094d\u0926\u0940',
      '\u0130stanbul': '\u0130stanbul',
      '\u02bcn': '\u0149',
      'ENG-13': 'ENG-13',
      eng13: 'eng13',
    };

    it.each(Object.entries(samples))('records how %s is split and stemmed', async (label, s) => {
      const dbg = await db.pool.query<{ alias: string; token: string }>(
        `SELECT alias, token FROM ts_debug('english', $1::text) WHERE alias <> 'blank'`,
        [s],
      );
      const vec = await scalar<string>(
        `SELECT to_tsvector('english'::regconfig, $1::text)::text AS v`,
        [s],
      );
      note(
        `check 4  ${label}  tokens=${JSON.stringify(dbg.rows.map((r) => `${r.alias}:${r.token}`))} vector=${vec}`,
      );
      expect(vec).toBeTypeOf('string');
    });

    it('accents stay significant: resume does not find résumé (D22, Q20)', async () => {
      const hit = await scalar<boolean>(
        `SELECT to_tsvector('english'::regconfig, normalize($1::text, NFC)) @@
                plainto_tsquery('english'::regconfig, normalize($2::text, NFC)) AS v`,
        ['r\u00e9sum\u00e9', 'resume'],
      );
      note(`check 4  "resume" finds "résumé": ${hit}`);
      expect(hit).toBe(false);
    });
  });

  describe('check 5: bad text in a bound parameter', () => {
    it('refuses NUL with SQLSTATE 22021', async () => {
      const error = await db.pool
        .query('SELECT $1::text AS v', ['a\u0000b'])
        .catch((e: unknown) => e);
      const code = (error as { code?: string }).code;
      note(`check 5  NUL -> code=${code}`);
      expect(code).toBe('22021');
    });

    it('sends an unpaired surrogate as U+FFFD without an error', async () => {
      const v = await scalar<string>('SELECT $1::text AS v', ['a\ud800b']);
      note(`check 5  lone surrogate -> ${JSON.stringify(v)}`);
      expect(v).toBe('a\ufffdb');
    });
  });

  describe('check 6: NFC and encoding (D34)', () => {
    it('normalize() is IMMUTABLE, so it may be used in an index and a generated column', async () => {
      const volatility = await scalar<string>(
        `SELECT provolatile::text AS v FROM pg_proc WHERE proname = 'normalize' AND pronargs = 2`,
      );
      note(`check 6  normalize() provolatile=${volatility}`);
      expect(volatility).toBe('i');
    });

    it('the migrated database has the generated columns and the expression index', async () => {
      const { rows } = await db.pool.query<{ table_name: string; gen: string; expr: string }>(
        `SELECT table_name, is_generated AS gen, generation_expression AS expr
           FROM information_schema.columns
          WHERE column_name = 'search_vector' ORDER BY table_name`,
      );
      note(`check 6  generated columns: ${JSON.stringify(rows)}`);
      expect(rows.map((r) => [r.table_name, r.gen])).toEqual([
        ['comment_search_text', 'ALWAYS'],
        ['issue_search_text', 'ALWAYS'],
      ]);
      // Postgres prints the index expression itself (`NORMALIZE(title, NFC)` on 17.12), so the
      // definition is compared case-insensitively. All three indexes must exist and be valid.
      const { rows: indexes } = await db.pool.query<{ name: string; def: string; valid: boolean }>(
        `SELECT c.relname AS name, pg_get_indexdef(c.oid) AS def, i.indisvalid AS valid
           FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
          WHERE c.relname = ANY($1::text[]) ORDER BY c.relname`,
        [
          [
            'comment_search_text_search_vector_idx',
            'issue_search_text_search_vector_idx',
            'issues_title_tsv_idx',
          ],
        ],
      );
      note(`check 6  indexes: ${indexes.map((r) => r.def).join(' | ')}`);
      expect(indexes.map((r) => r.name)).toEqual([
        'comment_search_text_search_vector_idx',
        'issue_search_text_search_vector_idx',
        'issues_title_tsv_idx',
      ]);
      expect(indexes.every((r) => r.valid)).toBe(true);
      const [comment, issue, title] = indexes.map((r) => r.def.toLowerCase());
      expect(comment).toContain('on public.comment_search_text using gin (search_vector)');
      expect(issue).toContain('on public.issue_search_text using gin (search_vector)');
      expect(title).toContain('on public.issues using gin (to_tsvector(');
      expect(title).toMatch(/normalize\(title, nfc\)/);
    });

    it('a query with the title expression uses the expression index', async () => {
      const client = await db.pool.connect();
      try {
        await client.query('SET enable_seqscan = off');
        const { rows } = await client.query<{ 'QUERY PLAN': string }>(
          `EXPLAIN SELECT id FROM issues WHERE ${TITLE_TSVECTOR_SQL} @@ plainto_tsquery('english'::regconfig, 'login')`,
        );
        const plan = rows.map((r) => r['QUERY PLAN']).join('\n');
        note(`check 6  title plan: ${plan.split('\n').slice(0, 3).join(' | ')}`);
        expect(plan).toContain('issues_title_tsv_idx');
      } finally {
        client.release();
      }
    });

    it('matches NFD and NFC titles with NFD and NFC queries once both sides are normalised', async () => {
      const nfc = 'M\u00fcller report';
      const nfd = 'Mu\u0308ller report';
      const client = await db.pool.connect();
      try {
        await client.query('CREATE TEMP TABLE s6a_titles (title text)');
        const grid: string[] = [];
        for (const [titleName, title] of [
          ['title NFC', nfc],
          ['title NFD', nfd],
        ] as const) {
          for (const [queryName, query] of [
            ['query NFC', 'M\u00fcller'],
            ['query NFD', 'Mu\u0308ller'],
          ] as const) {
            await client.query('TRUNCATE s6a_titles');
            await client.query('INSERT INTO s6a_titles VALUES ($1)', [title]);
            // The real expression text, and the query as the parser hands it over (NFC, D34).
            const hit = (
              await client.query<{ hit: boolean }>(
                `SELECT ${TITLE_TSVECTOR_SQL} @@ plainto_tsquery('english'::regconfig, $1::text) AS hit FROM s6a_titles`,
                [query.normalize('NFC')],
              )
            ).rows[0]?.hit;
            const raw = (
              await client.query<{ hit: boolean }>(
                `SELECT ${TITLE_TSVECTOR_SQL} @@ plainto_tsquery('english'::regconfig, $1::text) AS hit FROM s6a_titles`,
                [query],
              )
            ).rows[0]?.hit;
            grid.push(`${titleName} x ${queryName}: normalised=${hit} unnormalisedQuery=${raw}`);
            expect(hit, `${titleName} x ${queryName}`).toBe(true);
          }
        }
        note(`check 6  NFC/NFD grid: ${grid.join('; ')}`);
      } finally {
        client.release();
      }
    });

    it('computes the description and comment vectors with the same NFC rule', async () => {
      const sample = 'Mu\u0308ller crashes';
      const [d, c] = await Promise.all([
        scalar<string>(
          `SELECT ${DESCRIPTION_TSVECTOR_SQL.replace('description_text', '$1::text')} AS v`,
          [sample],
        ),
        scalar<string>(
          `SELECT ${COMMENT_TSVECTOR_SQL.replace('normalize(text,', 'normalize($1::text,')} AS v`,
          [sample],
        ),
      ]);
      expect(d).toBe(c);
      expect(d).toBe(
        await scalar<string>(`SELECT to_tsvector('english'::regconfig, $1::text) AS v`, [
          sample.normalize('NFC'),
        ]),
      );
    });
  });
});

describe('the migration on a database that already holds rows (§3)', () => {
  let old: TestDatabase;
  beforeAll(async () => {
    old = await createTestDatabase({ migrated: false });
  });
  afterAll(async () => {
    await old.drop();
  });

  it('fills search_vector for rows that existed before, normalised to NFC', async () => {
    const all = loadMigrations();
    // The search migration is found by its name: its number changes when it is generated again,
    // and migrations after it may exist.
    const searchAt = all.findIndex((m) => m.tag.endsWith('_search_storage'));
    expect(searchAt).toBeGreaterThan(0);
    const before = all.slice(0, searchAt);
    await migrate(old.pool, { log, appVersion: 'test', migrations: before });

    const client = await old.pool.connect();
    const nfd = 'Mu\u0308ller crashes';
    try {
      // Foreign keys are off for this session: only the search tables matter here.
      await client.query("SET session_replication_role = 'replica'");
      await client.query(
        `INSERT INTO issues (id, team_id, number, title, status_id, sort_order, creator_id, sync_groups)
         VALUES ('00000000-0000-7000-8000-000000000001', '00000000-0000-7000-8000-0000000000a1', 1, $1,
                 '00000000-0000-7000-8000-0000000000b1', 'a0', '00000000-0000-7000-8000-0000000000c1',
                 ARRAY['team:x'])`,
        [nfd],
      );
      await client.query(
        `INSERT INTO issue_search_text (issue_id, description_text)
         VALUES ('00000000-0000-7000-8000-000000000001', $1)`,
        [nfd],
      );
      await client.query(
        `INSERT INTO comments (id, issue_id, team_id, user_id, actor_kind, body, sync_groups)
         VALUES ('00000000-0000-7000-8000-000000000002', '00000000-0000-7000-8000-000000000001',
                 '00000000-0000-7000-8000-0000000000a1', '00000000-0000-7000-8000-0000000000c1', 'user',
                 '{}'::jsonb, ARRAY['team:x'])`,
      );
      await client.query(
        `INSERT INTO comment_search_text (comment_id, text)
         VALUES ('00000000-0000-7000-8000-000000000002', $1)`,
        [nfd],
      );
    } finally {
      client.release();
    }

    const result = await migrate(old.pool, { log, appVersion: 'test', migrations: all });
    expect(result.applied).toEqual(all.slice(searchAt).map((m) => m.tag));

    const expected = "'crash':2 'm\u00fcller':1";
    const issueVector = await old.pool.query<{ v: string }>(
      'SELECT search_vector::text AS v FROM issue_search_text',
    );
    const commentVector = await old.pool.query<{ v: string }>(
      'SELECT search_vector::text AS v FROM comment_search_text',
    );
    note(
      `check 6  existing rows after migration: issue=${issueVector.rows[0]?.v} comment=${commentVector.rows[0]?.v}`,
    );
    expect(issueVector.rows[0]?.v).toBe(expected);
    expect(commentVector.rows[0]?.v).toBe(expected);
    // The saved text is unchanged (D34).
    const saved = await old.pool.query<{ t: string }>(
      'SELECT description_text AS t FROM issue_search_text',
    );
    expect(saved.rows[0]?.t).toBe(nfd);
  });
});

describe('a database that is not UTF8 (D34)', () => {
  const name = `s6a_ascii_${Math.random().toString(16).slice(2, 10)}`;
  let url: string;

  beforeAll(async () => {
    await withAdmin(async (admin) => {
      await admin.query(
        `CREATE DATABASE ${name} TEMPLATE template0 ENCODING 'SQL_ASCII' LC_COLLATE 'C' LC_CTYPE 'C'`,
      );
    });
    url = testDatabaseUrl(name);
  });
  afterAll(async () => {
    await withAdmin(async (admin) => {
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    });
  });

  it('makes normalize() fail, which is why the startup check exists', async () => {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      const error = await client
        .query(`SELECT normalize('Mu\u0308ller', NFC)`)
        .catch((e: unknown) => e);
      const e = error as { code?: string; message?: string };
      note(
        `check 6  normalize() on SQL_ASCII -> code=${e.code} message=${JSON.stringify(e.message)}`,
      );
      expect(error).toBeInstanceOf(Error);
      expect(e.message).toMatch(
        /Unicode normalization can only be performed if server encoding is UTF8/,
      );
    } finally {
      await client.end();
    }
  });

  it('is refused by checkServerEncoding and by prepareDatabase before anything is created', async () => {
    const pool = createPool(url, log, { max: 1 });
    try {
      await expect(checkServerEncoding(pool)).rejects.toThrow(
        'The PostgreSQL database uses the SQL_ASCII encoding, but Surface needs UTF8 for search.',
      );
      const refusal = await prepareDatabase(pool, { log, appVersion: 'test' }).catch(
        (e: unknown) => e,
      );
      expect(refusal).toBeInstanceOf(StartupError);
      expect((refusal as StartupError).message).toBe(
        "The PostgreSQL database uses the SQL_ASCII encoding, but Surface needs UTF8 for search. Create the database with ENCODING 'UTF8' (the bundled postgres:17 image does), then restore your data into it with pg_dump and pg_restore.",
      );
      const { rows } = await pool.query<{ ext: number; mig: boolean }>(
        `SELECT (SELECT count(*)::int FROM pg_extension WHERE extname = 'pg_trgm') AS ext,
                to_regclass('schema_migrations') IS NOT NULL AS mig`,
      );
      expect(rows[0]).toEqual({ ext: 0, mig: false });
    } finally {
      await pool.end();
    }
  });
});

describe('text over the limit (SPEC-023 §4.2, D37)', () => {
  /** `tsvector` data (lexemes, padding, positions) cannot pass this (`MAXSTRPOS`). */
  const TSVECTOR_MAX = 1_048_575;
  type Table = 'issue_search_text' | 'comment_search_text';

  interface Indexed {
    hasProbe: boolean;
    hasLorem: boolean;
    lexemes: number;
    storedBytes: number;
    /** What Postgres checks against `MAXSTRPOS`: the string area, without header or entries. */
    checkedBytes: number;
  }

  /** Saves `text` the way a handler does (inside a rolled-back transaction) and reads what was indexed. */
  async function indexed(table: Table, text: string, probe = 'zzend'): Promise<Indexed> {
    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');
      // Foreign keys are off for this transaction: only the generated column matters here.
      await client.query("SET LOCAL session_replication_role = 'replica'");
      const insert =
        table === 'issue_search_text'
          ? 'INSERT INTO issue_search_text (issue_id, description_text) VALUES (gen_random_uuid(), $1)'
          : 'INSERT INTO comment_search_text (comment_id, text) VALUES (gen_random_uuid(), $1)';
      const { rows } = await client.query<{
        has_probe: boolean;
        has_lorem: boolean;
        lexemes: number;
        stored: number;
        whole: number;
      }>(
        `WITH saved AS (${insert} RETURNING search_vector)
         SELECT search_vector @@ to_tsquery('english', $2) AS has_probe,
                search_vector @@ to_tsquery('english', 'lorem') AS has_lorem,
                length(search_vector) AS lexemes,
                pg_column_size(search_vector) AS stored,
                pg_column_size(search_vector::text::tsvector) AS whole
           FROM saved`,
        [text, probe],
      );
      const row = rows[0] as NonNullable<(typeof rows)[number]>;
      return {
        hasProbe: row.has_probe,
        hasLorem: row.has_lorem,
        lexemes: row.lexemes,
        storedBytes: row.stored,
        // varlena header (4) + entry count (4) + 4 bytes per entry come before the string area.
        checkedBytes: row.whole - 8 - 4 * row.lexemes,
      };
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  /**
   * Only a libc database with LC_CTYPE C makes every non-ASCII character a word character. An ICU
   * database with datctype C may split text differently, so it is not held to the strict checks.
   */
  async function localeOf(): Promise<{ label: string; libcC: boolean }> {
    const row = await db.pool.query<{ provider: string; datctype: string }>(
      'SELECT datlocprovider AS provider, datctype FROM pg_database WHERE datname = current_database()',
    );
    const provider = row.rows[0]?.provider ?? '';
    const datctype = row.rows[0]?.datctype ?? '';
    return {
      label: `${provider === 'c' ? 'libc' : provider} ${datctype}`,
      libcC: provider === 'c' && datctype === 'C',
    };
  }

  /** ASCII text of exactly `bytes` bytes: filler words, the probe word, then spaces. */
  function textOfBytes(bytes: number): string {
    const body = `${'lorem '.repeat(34_132)}zzend`;
    return body + ' '.repeat(bytes - body.length);
  }

  it.each(['issue_search_text', 'comment_search_text'] as const)(
    'indexes %s text of exactly 204,800 bytes whole and cuts one byte more at 51,200 characters',
    async (table) => {
      const whole = await indexed(table, textOfBytes(SEARCH_TEXT_MAX_BYTES));
      const cut = await indexed(table, textOfBytes(SEARCH_TEXT_MAX_BYTES + 1));
      note(
        `limit    ${table}: 204800 bytes -> probe=${whole.hasProbe} checked=${whole.checkedBytes}; 204801 bytes -> probe=${cut.hasProbe} lorem=${cut.hasLorem} checked=${cut.checkedBytes}`,
      );
      expect(whole.hasProbe).toBe(true);
      expect(cut.hasProbe).toBe(false);
      expect(cut.hasLorem).toBe(true);
    },
  );

  it('measures the limit on the NFC form, not on the form that was saved', async () => {
    // 60,000 x ("e" + U+0301 + space) is 240,000 bytes saved but 180,000 bytes in NFC ("\u00e9 "):
    // under the limit, so it is indexed whole.
    const text = `${'e\u0301 '.repeat(60_000)}zzend`;
    expect(Buffer.byteLength(text)).toBeGreaterThan(SEARCH_TEXT_MAX_BYTES);
    expect(Buffer.byteLength(text.normalize('NFC'))).toBeLessThan(SEARCH_TEXT_MAX_BYTES);
    expect((await indexed('issue_search_text', text)).hasProbe).toBe(true);
  });

  it('gives the same vector as the unlimited expression for text under the limit', async () => {
    for (const text of ['Caf\u00e9 crashes', 'Cafe\u0301 crashes', '', 'login redirect fails']) {
      const row = await db.pool.query<{ same: boolean }>(
        `SELECT ${DESCRIPTION_TSVECTOR_SQL.replace('description_text', '$1::text')}
              = to_tsvector('english'::regconfig, normalize($1::text, NFC)) AS same`,
        [text],
      );
      expect(row.rows[0]?.same, JSON.stringify(text)).toBe(true);
    }
  });

  it('keeps a text of the worst shapes found under tsvector limit (original P-Q example, hyphen pairs, 51,200 characters)', async () => {
    const musical = [
      0x1d160, 0x1d161, 0x1d162, 0x1d163, 0x1d164, 0x1d1bd, 0x1d1be, 0x1d1bf, 0x1d1c0,
    ].map((c) => String.fromCodePoint(c));
    const symbols = (n: number): string => {
      let out = '';
      for (let i = 0; i < 5; i++) out += musical[Math.floor(n / 9 ** i) % 9];
      return out;
    };
    const pq = Array.from({ length: 4_874 }, (_, i) => `${symbols(2 * i)}-${symbols(2 * i + 1)}`);
    // Every 3-byte letter that is the same in NFC, is not a mark or a conjoining jamo and is
    // assigned: in a libc database with LC_CTYPE C all of them are word characters, so these are the parts of the
    // worst shape (hyphen pairs X-Y of two different 3-byte letters, 8 bytes with the space).
    const jamo = (c: number) =>
      (c >= 0x1100 && c <= 0x11ff) || (c >= 0xa960 && c <= 0xa97f) || (c >= 0xd7b0 && c <= 0xd7ff);
    const letters3: string[] = [];
    for (let c = 0x800; c <= 0xffff; c++) {
      if ((c >= 0xd800 && c <= 0xdfff) || jamo(c)) continue;
      const ch = String.fromCodePoint(c);
      if (/^[\p{M}\p{Cn}]$/u.test(ch) || ch.normalize('NFC') !== ch) continue;
      letters3.push(ch);
    }
    expect(letters3.length, 'letters left for 51,200 different parts').toBeGreaterThanOrEqual(
      51_200,
    );
    const pairs3 = (n: number) =>
      Array.from({ length: n }, (_, i) => `${letters3[2 * i]}-${letters3[2 * i + 1]}`).join(' ');
    // 4-byte letters (CJK Extension B, all assigned and the same in NFC).
    const pairs4 = (n: number) =>
      Array.from(
        { length: n },
        (_, i) =>
          `${String.fromCodePoint(0x20000 + ((2 * i) % 42_720))}-${String.fromCodePoint(0x20000 + ((2 * i + 1) % 42_720))}`,
      ).join(' ');
    const shapes: [string, string, { minRatio?: number; cut?: boolean }][] = [
      ['P-Q musical symbols', pq.join(' '), {}],
      [
        '25,600 hyphen pairs of different 3-byte letters (204,799 bytes)',
        pairs3(25_600),
        { minRatio: 3.0 },
      ],
      ['25,600 hyphen pairs of 3-byte letters plus 8 bytes (cut)', pairs3(25_601), { cut: true }],
      ['12,800 hyphen pairs of 4-byte letters (127,999 bytes)', pairs4(12_800), {}],
      ['20,481 hyphen pairs of 4-byte letters (204,809 bytes, cut)', pairs4(20_481), { cut: true }],
    ];
    for (const [label, text, expectation] of shapes) {
      const nfc = text.normalize('NFC');
      const over = Buffer.byteLength(nfc) > SEARCH_TEXT_MAX_BYTES;
      const indexedBytes = Buffer.byteLength(
        over ? Array.from(nfc).slice(0, SEARCH_TEXT_CUT_CHARS).join('') : nfc,
      );
      if (expectation.cut)
        expect(Buffer.byteLength(nfc), label).toBeGreaterThan(SEARCH_TEXT_MAX_BYTES);
      const result = await indexed('issue_search_text', text);
      note(
        `limit    ${label}: ${Buffer.byteLength(nfc)} NFC bytes (${indexedBytes} indexed) -> lexemes=${result.lexemes} checked=${result.checkedBytes} stored=${result.storedBytes} ratio=${(result.checkedBytes / indexedBytes).toFixed(2)}`,
      );
      expect(result.checkedBytes, label).toBeLessThan(TSVECTOR_MAX);
      // The rules of the proof (PLAN-023 S6a "As built", the user's 5 times limit of 2026-12-01):
      // A: at most 5 x (indexed bytes + 1); B: at most 1,024,000 (5 x 204,800); C: a cut text at
      // most 413,600. "About 3.5 times" is only an estimate and is not asserted.
      expect(result.checkedBytes, `${label}: rule A`).toBeLessThanOrEqual(5 * (indexedBytes + 1));
      expect(result.checkedBytes, `${label}: rule B`).toBeLessThanOrEqual(1_024_000);
      if (expectation.cut)
        expect(result.checkedBytes, `${label}: rule C`).toBeLessThanOrEqual(413_600);
      // Only in a libc database with LC_CTYPE C is every non-ASCII character a word character, so only there must the
      // worst text really be that big (a mistake in the text would otherwise pass unnoticed).
      if (expectation.minRatio !== undefined && (await localeOf()).libcC) {
        expect(result.checkedBytes / indexedBytes, `${label}: ratio`).toBeGreaterThanOrEqual(
          expectation.minRatio,
        );
      }
    }
    expect(SEARCH_TEXT_CUT_CHARS).toBe(51_200);
  });

  it('refuses the P-Q example with the old, unlimited expression in a libc database with LC_CTYPE C, and with no other error elsewhere', async () => {
    const musical = [
      0x1d160, 0x1d161, 0x1d162, 0x1d163, 0x1d164, 0x1d1bd, 0x1d1be, 0x1d1bf, 0x1d1c0,
    ].map((c) => String.fromCodePoint(c));
    const part = (n: number) =>
      Array.from({ length: 5 }, (_, i) => musical[Math.floor(n / 9 ** i) % 9]).join('');
    const text = Array.from({ length: 4_874 }, (_, i) => `${part(2 * i)}-${part(2 * i + 1)}`).join(
      ' ',
    );
    const error = await db.pool
      .query("SELECT to_tsvector('english'::regconfig, normalize($1::text, NFC))", [text])
      .then(() => undefined)
      .catch((e: unknown) => e as { code?: string; message?: string });
    const locale = await localeOf();
    note(
      error === undefined
        ? `limit    old expression on P-Q: did NOT fail (${locale.label}: these symbols are not all word characters)`
        : `limit    old expression on P-Q: failed (${locale.label}), code=${error.code} message=${error.message}`,
    );
    if (locale.libcC) {
      // The check can fail: under C the unlimited expression must overflow, with this error.
      expect(error?.code).toBe('54000');
      expect(error?.message).toMatch(/string is too long for tsvector/);
    } else if (error !== undefined) {
      // Elsewhere it may or may not overflow, but never with another error.
      expect(error.code).toBe('54000');
    }
  });
});

// PLAN-023 S7 and S8: the operation itself, through the executor.
describe('issue.search', () => {
  let h: ExecutorHarness;
  let executor: ReturnType<typeof testExecutor>['executor'];
  let actor: ReturnType<typeof actorFor>;

  async function ok<T = unknown>(operation: string, input: object): Promise<T> {
    const result = await executor.execute(operation, input, actor);
    if (!result.ok) throw new Error(`${operation}: ${result.error.message}`);
    return result.result as T;
  }
  interface Answer {
    nodes: {
      issue: { identifier: string; title: string };
      matchedIn: string;
      snippet: { text: string; highlights: [number, number][] } | null;
      comment: { author: { name: string } } | null;
      titleHighlights: [number, number][];
    }[];
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
    totalCount?: number;
  }
  const found = async (input: object) => ok<Answer>('issue.search', input);
  const identifiers = (answer: Answer) => answer.nodes.map((n) => n.issue.identifier);

  beforeAll(async () => {
    h = await executorHarness();
    const userId = randomUUID();
    await h.pool.query(
      `INSERT INTO users (id, email, name, display_name, role, sync_groups)
       VALUES ($1, 'ana@example.com', 'Ana', 'ana', 'member', ARRAY['workspace'])`,
      [userId],
    );
    actor = actorFor({
      id: userId,
      memberships: [{ teamId: h.teams.eng, private: false }],
      publicTeams: [h.teams.eng],
    });
    executor = testExecutor(h.pool).executor;
    await ok('issue.create', { team: 'ENG', title: 'Login redirect fails' });
    await ok('issue.create', {
      team: 'ENG',
      title: 'Payments',
      description: 'The <script> login & checkout crashed',
    });
    await ok('issue.create', { team: 'ENG', title: 'Blocks ENG-1' });
    await ok('comment.create', { issue: 'ENG-3', body: 'Only zebra crossings' });
  });
  afterAll(async () => {
    await h.close();
  });

  it('matches stems and the last word as a prefix, title hits first', async () => {
    expect(identifiers(await found({ query: 'logi' }))).toEqual(['ENG-1', 'ENG-2']);
    expect(identifiers(await found({ query: 'crashes' }))).toEqual(['ENG-2']);
  });

  it('needs every word in one source', async () => {
    expect(identifiers(await found({ query: 'payments checkout' }))).toEqual([]);
  });

  it('puts an identifier hit first and checks the other words against its title', async () => {
    expect(identifiers(await found({ query: 'eng-1' }))).toEqual(['ENG-1', 'ENG-3']);
    expect(identifiers(await found({ query: 'ENG-1 redirect' }))).toEqual(['ENG-1']);
    expect(identifiers(await found({ query: 'ENG-1 zebra' }))).toEqual([]);
  });

  it('cuts a plain-text snippet with highlights, and names the comment author', async () => {
    const [description] = (await found({ query: 'checkout' })).nodes;
    expect(description?.matchedIn).toBe('description');
    expect(description?.snippet?.text).toContain('<script> login & checkout');
    const [from, to] = description?.snippet?.highlights[0] ?? [0, 0];
    expect(description?.snippet?.text.slice(from, to)).toBe('checkout');
    const [comment] = (await found({ query: 'zebra' })).nodes;
    expect(comment?.matchedIn).toBe('comment');
    expect(comment?.comment?.author.name).toBe('Ana');
    expect(comment?.snippet?.text).toContain('zebra');
  });

  it('pages without repeating or skipping, and counts every match', async () => {
    const first = await found({ query: 'login', limit: 1, withTotal: true });
    const second = await found({ query: 'login', limit: 1, cursor: first.pageInfo.endCursor });
    expect([...identifiers(first), ...identifiers(second)]).toEqual(['ENG-1', 'ENG-2']);
    expect(first.totalCount).toBe(2);
    expect(second.pageInfo.hasNextPage).toBe(false);
  });

  it('accepts any text without a database error', async () => {
    for (const query of ['a&b|c!d:e "x y"', "''):*", '\u0000\ud800zz', 'क्ष ʼa İ', '!!']) {
      const result = await executor.execute('issue.search', { query }, actor);
      expect(result.ok || result.error.code === 'INVALID_INPUT', query).toBe(true);
    }
  });
});

// SPEC-023 E10 to E12, AC-38 and the shared case table of `search-cases.ts`. WRITTEN, NOT RUN.
describe('issue.search: edge cases, any text, and the shared cases', () => {
  let h: ExecutorHarness;
  let executor: ReturnType<typeof testExecutor>['executor'];
  let actor: ReturnType<typeof actorFor>;

  async function ok<T = unknown>(operation: string, input: object): Promise<T> {
    const result = await executor.execute(operation, input, actor);
    if (!result.ok) throw new Error(`${operation}: ${result.error.message}`);
    return result.result as T;
  }
  interface Answer {
    nodes: { issue: { identifier: string }; matchedIn: string }[];
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
    totalCount?: number;
    totalCountCapped?: boolean;
  }
  const found = (input: object) => ok<Answer>('issue.search', input);
  const identifiers = (answer: Answer) => answer.nodes.map((n) => n.issue.identifier);

  beforeAll(async () => {
    h = await executorHarness();
    const userId = randomUUID();
    await h.pool.query(
      `INSERT INTO users (id, email, name, display_name, role, sync_groups)
       VALUES ($1, 'ida@example.com', 'Ida', 'ida', 'admin', ARRAY['workspace'])`,
      [userId],
    );
    actor = actorFor({
      id: userId,
      role: 'admin',
      memberships: [{ teamId: h.teams.eng, private: false }],
      publicTeams: [h.teams.eng],
    });
    executor = testExecutor(h.pool).executor;
  });
  afterAll(async () => {
    await h.close();
  });

  /** The team with `key`, made when missing, and visible to the actor. */
  async function team(key: string): Promise<void> {
    const select = 'SELECT id FROM teams WHERE key = $1';
    let { rows } = await h.pool.query<{ id: string }>(select, [key]);
    if (rows.length === 0) {
      await ok('team.create', { name: `Team ${key}`, key });
      ({ rows } = await h.pool.query<{ id: string }>(select, [key]));
      actor = { ...actor, publicTeams: [...actor.publicTeams, rows[0]?.id ?? ''] };
    }
  }

  /** The case's issues under their own identifiers, then the answer, then all of them trashed. */
  async function runCase(searchCase: SearchCase, offset: number): Promise<void> {
    const made: string[] = [];
    const byIdentifier = new Map<string, string>();
    for (const issue of searchCase.issues) {
      const [key = '', number = '0'] = issue.identifier.split('-');
      await team(key);
      const id = uuidv7();
      await ok('issue.create', { id, team: key, title: issue.title });
      // Out of the way of the teams' own counters first, so no number is taken twice.
      await h.pool.query('UPDATE issues SET number = $2 WHERE id = $1', [id, Number(number)]);
      made.push(id);
      byIdentifier.set(issue.identifier, issue.id);
    }
    const answer = await found({ query: searchCase.query, limit: 50 });
    expect(
      identifiers(answer)
        .map((identifier) => byIdentifier.get(identifier))
        .sort(),
      searchCase.name,
    ).toEqual([...searchCase.expected].sort());
    for (const [index, id] of made.entries()) {
      await ok('issue.delete', { issue: id });
      await h.pool.query('UPDATE issues SET number = $2 WHERE id = $1', [id, offset + index]);
    }
  }

  it('answers the cases the device answers', async () => {
    for (const [index, searchCase] of SEARCH_CASES.entries()) {
      await runCase(searchCase, 100_000 * (index + 1));
    }
  });

  it('finds no word of a deleted comment (E10)', async () => {
    const made = await ok<{ identifier: string }>('issue.create', {
      team: 'ENG',
      title: 'Comment holder',
    });
    await ok('comment.create', { issue: made.identifier, body: 'quokka sighting' });
    expect(identifiers(await found({ query: 'quokka' }))).toEqual([made.identifier]);
    const { rows } = await h.pool.query<{ id: string }>(
      `SELECT c.id FROM comments c JOIN comment_search_text t ON t.comment_id = c.id
        WHERE t.text LIKE '%quokka%'`,
    );
    await ok('comment.delete', { comment: rows[0]?.id });
    expect(identifiers(await found({ query: 'quokka' }))).toEqual([]);
  });

  it('finds a comment on an archived issue only with archived issues, ranked last (E11)', async () => {
    const archived = await ok<{ id: string; identifier: string }>('issue.create', {
      team: 'ENG',
      title: 'Old one',
    });
    await ok('comment.create', { issue: archived.identifier, body: 'axolotl notes' });
    const live = await ok<{ identifier: string }>('issue.create', {
      team: 'ENG',
      title: 'New one',
      description: 'axolotl plan',
    });
    await h.pool.query('UPDATE issues SET archived_at = now() WHERE id = $1', [archived.id]);
    expect(identifiers(await found({ query: 'axolotl' }))).toEqual([live.identifier]);
    const all = await found({ query: 'axolotl', includeArchived: true });
    expect(identifiers(all)).toEqual([live.identifier, archived.identifier]);
    expect(all.nodes[1]?.matchedIn).toBe('comment');
  });

  it('matches digits written after a hyphen', async () => {
    const made = await ok<{ identifier: string }>('issue.create', {
      team: 'ENG',
      title: 'Fix utf-8 decoding',
    });
    for (const query of ['utf-8', 'utf-8 decoding', 'decoding utf-8']) {
      expect(identifiers(await found({ query })), query).toEqual([made.identifier]);
    }
  });

  it('stops at 500 hits and says the count is capped (E12)', async () => {
    for (let n = 0; n < 501; n += 1) {
      await ok('issue.create', { team: 'ENG', title: `zyzzyva ${n}` });
    }
    let cursor: string | null = null;
    let total = 0;
    do {
      const page: Answer = await found({
        query: 'zyzzyva',
        limit: 50,
        withTotal: true,
        ...(cursor === null ? {} : { cursor }),
      });
      expect(page.totalCount).toBe(500);
      expect(page.totalCountCapped).toBe(true);
      total += page.nodes.length;
      cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
    } while (cursor !== null);
    expect(total).toBe(500);
  }, 120_000);

  it('answers any text with a result or INVALID_INPUT, never a database error (AC-38)', async () => {
    const piece = fc.oneof(
      fc.constantFrom('&', '|', '!', '(', ')', ':', '*', '<', '>', "'", '\\', '"', ' ', '-', '1'),
      fc.constantFrom('é', 'é', 'Ж', 'ع', 'क', '中', 'ʼ', '🙂', '\u0000', '\ud800', 'the'),
      fc.string({ unit: 'grapheme', maxLength: 8 }),
    );
    await fc.assert(
      fc.asyncProperty(fc.array(piece, { maxLength: 60 }), async (pieces) => {
        const query = pieces.join('').slice(0, 400);
        const result = await executor.execute('issue.search', { query }, actor);
        expect(result.ok || result.error.code === 'INVALID_INPUT', query).toBe(true);
      }),
      propertyParameters({ seed: 20261231, numRuns: 100 }, { full: true }),
    );
  }, 120_000);
});
