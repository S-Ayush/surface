// PLAN-011 S8 hardening (SPEC-011 §4.8, AC-20, AC-23): every handler that writes an issue or one
// of its children takes the issue row lock through `lockIssueForWrite`, in its lifecycle rule's
// mode, before any write, and takes no lock that comes earlier in the global order (workspace →
// team → status and label rows → issue rows → thread root comment) after it. The list of writers
// is built from the handler registry, not written by hand: a mutation of an issue domain (issue,
// comment with reactions, attachment, relation) or one whose input names an issue or a comment
// joins it as soon as its handler is registered. A mutation of a domain this file doesn't
// classify fails, so a new domain is decided here, once.
import {
  ISSUE_LIFECYCLE_RULES,
  issueLockModeOf,
  NEW_TEAM_SETTINGS,
  type RefType,
} from '@surface/domain';
import type { OperationDomain } from '@surface/operations';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LOCKS } from '../src/db/locks.js';
import type { HandlerContext } from '../src/executor/context.js';
import { refPlan } from '../src/executor/refs/plan.js';
import { issueAccess } from '../src/handlers/issues/access.js';
import { HANDLERS } from '../src/handlers/index.js';
import type * as Lifecycle from '../src/issues/lifecycle.js';
import { lockIssueForWrite } from '../src/issues/lifecycle.js';
import {
  answerFrom,
  HANDLER_INPUTS,
  OWN_SQL_TEST,
  runHandler,
} from './support/issue-handler-sql.js';
import { ADA_ID, memoryIssues, NOW } from './support/memory-issues.js';
import { recordingDb } from './support/scripted-db.js';

// The real lock, recorded: the SQL below shows what it did, the spy that the handler called it.
vi.mock('../src/issues/lifecycle.js', async (importOriginal) => {
  const real = await importOriginal<typeof Lifecycle>();
  return { ...real, lockIssueForWrite: vi.fn(real.lockIssueForWrite) };
});

/** Domains whose mutations write an issue or a child row of one (domain-model §7). */
const ISSUE_DOMAINS: ReadonlySet<OperationDomain> = new Set([
  'issue',
  'comment',
  'attachment',
  'relation',
  'triage',
]);
/**
 * Domains whose mutations write no issue row and no child row through an issue lock. `label`
 * cascades into issues (`label.delete`) in `cascade` mode through `repo.updateWhere`, which locks
 * them in ascending id after the label row: the lifecycle table test checks that path.
 */
const OTHER_DOMAINS: ReadonlySet<OperationDomain> = new Set([
  'platform',
  'workspace',
  'user',
  'invite',
  'team',
  'status',
  'label',
  'draft',
  'view',
  // PLAN-043 S3: document and link mutations write no issue rows.
  'document',
  // PLAN-021 S5: `viewPreference.*` write the actor's own preference rows only.
  'personal',
  // PLAN-032: cycle mutations write cycle rows, and the roll and the disable path lock the issue
  // rows they move `FOR UPDATE` themselves, after the cycle rows.
  'cycle',
  // PLAN-033: project mutations write project rows; `milestone.delete` clears the milestone from
  // issues it locks itself, after the project and milestone rows.
  'project',
  'milestone',
  // PLAN-044: `template.*` write template rows only; an issue made from one is `issue.create`.
  'template',
  'debug',
]);
/** References to an existing issue or child row: naming one in a mutation means writing under it. */
const ISSUE_REFS: ReadonlySet<RefType> = new Set(['IssueRef', 'CommentRef']);
/**
 * Writers that lock no existing issue row, with the reason. `issue.create` takes the team row, its
 * status and labels, then the counter, then inserts (§4.8); `issue-handlers.test.ts` checks it.
 */
const NO_ISSUE_ROW = new Set(['issue.create']);
/**
 * Writers that lock two issue rows, so the one-lock harness here doesn't fit them:
 * `relation-handlers.test.ts` checks their locks (SPEC-030 §4.3).
 */
const TWO_ISSUE_ROWS = new Set([
  'relation.create',
  'relation.delete',
  'issue.automate',
  'issue.moveTeam',
  // Several creates, each with the parent's locks: run on Postgres by the registry examples.
  'issue.bulkCreate',
]);

const mutations = HANDLERS.filter((h) => h.op.kind === 'mutation');
const writers = mutations.filter(
  (h) =>
    !NO_ISSUE_ROW.has(h.op.name) &&
    !TWO_ISSUE_ROWS.has(h.op.name) &&
    // `favorite.*` and `recent.*` name an issue but write no issue or child row: they hold it
    // `FOR KEY SHARE` through `lockOwnerAndTarget` (`lock-target.test.ts`).
    h.op.domain !== 'personal' &&
    (ISSUE_DOMAINS.has(h.op.domain) || refPlan(h.op).some((ref) => ISSUE_REFS.has(ref.type))),
);
/** A row lock on a row that comes before the issue rows in the global order (§4.8). */
const EARLIER_ROW_LOCK =
  /from "(workspace|teams|workflow_statuses|labels)".* for (update|no key update|share|key share)$/;

describe('the issue writers, from the handler registry', () => {
  it('classifies the domain of every registered mutation', () => {
    const unclassified = mutations
      .filter(({ op }) => !ISSUE_DOMAINS.has(op.domain) && !OTHER_DOMAINS.has(op.domain))
      .map(({ op }) => `${op.name} (${op.domain})`);
    expect(unclassified, 'Add the domain to ISSUE_DOMAINS or OTHER_DOMAINS').toEqual([]);
  });

  it('finds every operation of the lifecycle rule table that has a handler, and nothing else', () => {
    const names = writers.map((h) => h.op.name).sort();
    const operations = Object.entries(ISSUE_LIFECYCLE_RULES).filter(
      ([name, rule]) => rule.kind === 'operation' && HANDLERS.some((h) => h.op.name === name),
    );
    // Every writer has a rule; every edit or lifecycle rule is a writer. A cascade rule is one when
    // its handler locks the issue row itself (`attachment.setPreview`), not through the repo's
    // bulk path (`label.delete`, checked by the lifecycle table test).
    expect(names.filter((name) => ISSUE_LIFECYCLE_RULES[name] === undefined)).toEqual([]);
    const required = operations
      .filter(([, rule]) => rule.mode !== 'cascade')
      .map(([name]) => name)
      .sort();
    expect(names).toEqual(expect.arrayContaining(required));
    expect(names.filter((name) => !required.includes(name))).toEqual(['attachment.setPreview']);
    // What M1 has registered so far.
    expect(names).toEqual(
      expect.arrayContaining([
        'attachment.createFile',
        'attachment.createLink',
        'attachment.update',
        'attachment.delete',
        'attachment.setPreview',
        'issue.update',
        'issue.updateDescription',
        'issue.delete',
        'issue.restore',
        'issue.purge',
        'issue.autoArchive',
        'issue.autoClose',
        'comment.create',
        'comment.update',
        'comment.delete',
        'comment.resolve',
        'comment.reopen',
        'reaction.set',
      ]),
    );
  });

  it('has an input to run each writer with, or a test of its own on SQL', () => {
    for (const { op } of writers) {
      if (OWN_SQL_TEST.has(op.name)) continue;
      expect(HANDLER_INPUTS[op.name], `Add ${op.name} to HANDLER_INPUTS`).toBeDefined();
    }
  });
});

describe.each(writers.filter((h) => !OWN_SQL_TEST.has(h.op.name)).map((h) => h.op.name))(
  '%s',
  (name) => {
    beforeEach(() => {
      vi.mocked(lockIssueForWrite).mockClear();
    });

    it('calls lockIssueForWrite in its rule’s mode before any write, and locks no earlier row after it (§4.8)', async () => {
      const texts = (await runHandler(name, 'live')).map((s) => s.text);
      expect(vi.mocked(lockIssueForWrite).mock.calls.map((call) => call[3])).toEqual([
        issueLockModeOf(name),
      ]);
      const lock = texts.findIndex((text) => /from "issues" .* for update$/.test(text));
      expect(lock, texts.join('\n')).toBeGreaterThanOrEqual(0);
      const firstWrite = texts.findIndex((text) => text.startsWith('repo.'));
      if (firstWrite >= 0) expect(lock).toBeLessThan(firstWrite);
      const after = texts.slice(lock + 1).filter((text) => EARLIER_ROW_LOCK.test(text));
      expect(after, 'a team, status or label lock after the issue lock').toEqual([]);
    });
  },
);

describe('the order lock of issue.create (PLAN-020 S5, SPEC-011 §4.8)', () => {
  it('is a shared advisory lock on LOCKS.issueOrder, transaction-scoped, with a key of its own', async () => {
    const { db, statements } = recordingDb();
    await issueAccess({ tx: db } as unknown as HandlerContext).lockOrder();
    expect(statements).toHaveLength(1);
    // `_xact` is released at COMMIT or ROLLBACK, never earlier: held until the transaction ends.
    expect(statements[0]?.text).toMatch(/^SELECT pg_advisory_xact_lock_shared\(\$1::bigint\)$/);
    // The value, not only the text: the sync lock (or any other key) here would serialise everything.
    expect(statements[0]?.params).toEqual([LOCKS.issueOrder]);
    expect(statements[0]?.params).not.toEqual([LOCKS.sync]);
    const keys = Object.values(LOCKS);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('is taken by the real handler before the first row lock, the team row’s included', async () => {
    const m = memoryIssues();
    const snake = (key: string) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
    const team = Object.fromEntries(
      Object.entries({ ...NEW_TEAM_SETTINGS, ...m.eng }).map(([k, v]) => [snake(k), v]),
    );
    const { db, statements } = recordingDb(
      answerFrom({
        teams: team,
        workflow_statuses: { id: m.eng.defaultStatusId, team_id: m.eng.id, category: 'backlog' },
      }),
    );
    const found = HANDLERS.find((h) => h.op.name === 'issue.create');
    if (found === undefined) throw new Error('no handler for issue.create');
    const ctx = {
      actor: {
        kind: 'user',
        userId: ADA_ID,
        groups: [],
        publicTeams: [m.eng.id],
        memberOf: [m.eng.id],
      },
      tx: db,
      // Stops the handler after the locks; only the order of the statements is checked.
      repo: { insert: () => Promise.reject(new Error('stop')) },
      refs: { team: { id: m.eng.id, key: 'ENG', private: false } },
      now: () => NOW,
      emit: () => undefined,
      order: { respace: false, maxKeyLength: 128, jitter: () => 'jjjj', random: () => 0 },
    } as unknown as HandlerContext;
    const input = found.op.input.parse({ team: 'ENG', title: 'Fix login' });
    await found.run(ctx, input).catch(() => undefined);
    const texts = statements.map((s) => s.text);
    const lock = texts.findIndex((t) => t.startsWith('SELECT pg_advisory_xact_lock_shared'));
    const firstRowLock = texts.findIndex((t) =>
      /\bfor (update|no key update|share|key share)$/.test(t),
    );
    expect(lock, texts.join('\n')).toBe(0);
    expect(firstRowLock, texts.join('\n')).toBeGreaterThan(lock);
    // Not vacuous: the team row's `FOR SHARE` is what comes right after it.
    expect(texts[firstRowLock]).toMatch(/from "teams".* for share$/);
  });
});

describe('the order lock of issue.update with position (PLAN-020 S9, SPEC-011 §4.8)', () => {
  it('is taken first, before the status, label and issue row locks, when position is sent', async () => {
    const texts = (
      await runHandler('issue.update', 'live', {
        issue: 'ENG-1',
        status: 'Todo',
        position: { after: 'ENG-2' },
      })
    ).map((s) => s.text);
    expect(texts[0], texts.join('\n')).toMatch(/^SELECT pg_advisory_xact_lock_shared/);
    const firstRowLock = texts.findIndex((t) =>
      /\bfor (update|no key update|share|key share)$/.test(t),
    );
    expect(firstRowLock, texts.join('\n')).toBeGreaterThan(0);
  });

  it('is not taken by an edit without position', async () => {
    const texts = (await runHandler('issue.update', 'live')).map((s) => s.text);
    expect(texts.some((t) => t.includes('pg_advisory_xact_lock_shared'))).toBe(false);
  });
});
