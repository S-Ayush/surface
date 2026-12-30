// SPEC-072 §6, AC-12: the test email goes to the caller alone, needs SMTP, and is limited.
import type { Actor } from '@surface/domain';
import { describe, expect, it, vi } from 'vitest';
import type { HandlerContext } from '../../src/executor/context.js';
import { SurfaceError } from '../../src/executor/errors.js';
import send, { EMAIL_NOT_SET_UP } from '../../src/handlers/system/send-test-email.js';
import {
  allowTestEmail,
  nextTestEmail,
  TEST_EMAILS_PER_HOUR,
} from '../../src/handlers/system/test-email-limit.js';
import type { Pool } from '../../src/db/pool.js';
import type { EmailJob } from '../../src/mail/job.js';

const HOUR = 3_600_000;

function context({ configured = true, wait }: { configured?: boolean; wait?: number } = {}) {
  const queued: EmailJob[] = [];
  const counted: string[] = [];
  const actor = { kind: 'user', userId: 'me' } as unknown as Actor;
  const ctx = {
    actor,
    publicUrl: 'https://surface.example.com',
    now: () => new Date(0),
    system: {
      emailConfigured: configured,
      recipient: (userId: string) =>
        Promise.resolve({ email: `${userId}@example.com`, workspaceName: 'Acme' }),
      countTestEmail: (userId: string) => {
        counted.push(userId);
        return Promise.resolve(wait);
      },
    },
    enqueueEmail: (job: EmailJob) => {
      queued.push(job);
      return Promise.resolve(true);
    },
  } as unknown as HandlerContext;
  return { ctx, queued, counted };
}

describe('system.sendTestEmail', () => {
  it('queues one email to the caller’s own address', async () => {
    const { ctx, queued, counted } = context();

    await expect(send.run(ctx, {})).resolves.toEqual({ queued: true });

    expect(queued).toEqual([
      {
        template: 'test',
        to: 'me@example.com',
        workspaceName: 'Acme',
        link: 'https://surface.example.com/settings/workspace/system',
      },
    ]);
    expect(counted).toEqual(['me']);
  });

  it('refuses without SMTP, counting and queuing nothing', async () => {
    const { ctx, queued, counted } = context({ configured: false });

    await expect(send.run(ctx, {})).rejects.toThrow(new SurfaceError('CONFLICT', EMAIL_NOT_SET_UP));
    expect(queued).toEqual([]);
    expect(counted).toEqual([]);
  });

  it('refuses over the limit with the time to wait', async () => {
    const { ctx, queued } = context({ wait: 90 });

    await expect(send.run(ctx, {})).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      message: 'You can send 5 test emails an hour. Try again in 2 minutes.',
      details: { retryAfter: 90 },
    });
    expect(queued).toEqual([]);
  });
});

describe('the limit of 5 an hour', () => {
  it('allows 5, then none until the oldest is an hour old', () => {
    let at: number[] = [];
    for (let i = 0; i < TEST_EMAILS_PER_HOUR; i++) {
      const next = nextTestEmail(at, i * 1000);
      expect(next.allowed).toBe(true);
      if (next.allowed) at = next.at;
    }
    expect(nextTestEmail(at, 10_000)).toEqual({ allowed: false, retryAfterSeconds: 3590 });
    expect(nextTestEmail(at, HOUR + 1).allowed).toBe(true);
  });

  it('keeps the count in system_status, locked, and writes nothing when refusing', async () => {
    const run = async (previous: number[]) => {
      const queries: string[] = [];
      const client = {
        on: vi.fn(),
        removeAllListeners: vi.fn(),
        release: vi.fn(),
        query: (text: string) => {
          queries.push(text);
          return Promise.resolve({ rows: [{ value: { at: previous } }] });
        },
      };
      const pool = { connect: () => Promise.resolve(client) } as unknown as Pool;
      const wait = await allowTestEmail(pool, 'me', new Date(HOUR));
      return { wait, queries };
    };

    const allowed = await run([]);
    expect(allowed.wait).toBeUndefined();
    expect(allowed.queries.some((q) => q.includes('FOR UPDATE'))).toBe(true);
    expect(allowed.queries.some((q) => q.startsWith('UPDATE system_status'))).toBe(true);

    const refused = await run([1, 2, 3, 4, 5]);
    expect(refused.wait).toBe(1);
    expect(refused.queries.some((q) => q.startsWith('UPDATE'))).toBe(false);
  });
});
