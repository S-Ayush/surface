// SPEC-040 AC-12 (§6.1; PLAN-040 S8): the digest email. What it says, that nothing from a name or
// a title is markup or a header, that it is never retried and that its logs hold no title or
// address. The SMTP server is the fake one on 127.0.0.1.
import type { PoolClient } from 'pg';
import { pino } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { enqueueEmail, processEmailJob, type DigestJob } from '../src/mail/job.js';
import { emailSealKey, seal } from '../src/mail/seal.js';
import { createMailer, type Mailer, type SmtpFailure } from '../src/mail/smtp.js';
import { renderEmail, type DigestEmail } from '../src/mail/templates.js';
import { startFakeSmtp, type FakeSmtp } from './fake-smtp.js';
import { captureLogs } from './helpers.js';

const key = emailSealKey('a'.repeat(64));
const URL_BASE = 'https://surface.example.com';
const item = (n: number, title = 'Login fails') => ({
  identifier: `ENG-${n}`,
  title,
  what: 'leo commented',
  link: `${URL_BASE}/issue/ENG-${n}`,
});
const digest: DigestEmail = {
  template: 'digest',
  workspaceName: 'Acme',
  link: `${URL_BASE}/inbox`,
  settingsLink: `${URL_BASE}/settings/account/notifications`,
  total: 1,
  items: [item(42)],
};
const NOW = new Date('2026-12-30T12:00:00.000Z');
const job: DigestJob = {
  template: 'digest',
  userId: '0192f0c1-7e5a-7b3c-9d4e-000000000001',
  queuedAt: NOW.toISOString(),
  attempt: 0,
  link: `${URL_BASE}/inbox`,
  settingsLink: `${URL_BASE}/settings/account/notifications`,
  rows: [{ id: '0192f0c1-7e5a-7b3c-9d4e-000000000101', at: NOW.toISOString() }],
};
const composed = { to: 'ada@example.com', email: digest };
const FAST = { connectionMs: 2000, greetingMs: 2000, socketMs: 2000 };

/** One attempt at `attempted`, with the mail built as `compose` says. */
async function attempt(
  mailer: Mailer,
  {
    attempted = job,
    now = NOW,
    compose = () => Promise.resolve<typeof composed | undefined>(composed),
    log = pino({ level: 'silent' }),
    requeued = () => Promise.resolve(),
  } = {},
) {
  const requeue = vi.fn((_next: DigestJob, _delaySeconds: number) => requeued());
  const sealed = seal(key, JSON.stringify(attempted));
  const result = await processEmailJob(
    { id: 'job-1', data: { sealed }, retryCount: 0 },
    { mailer, key, log, clock: () => now, digest: { compose, requeue } },
  ).then(
    (done) => done.status,
    () => 'failed',
  );
  return { result, requeue };
}

const refusing = (failure: SmtpFailure): Mailer => ({
  send: vi.fn(() => Promise.resolve({ ok: false as const, permanent: false, failure })),
  close: () => undefined,
});

let smtp: FakeSmtp | undefined;
afterEach(async () => {
  await smtp?.close();
  smtp = undefined;
});

describe('the digest email', () => {
  it('names the one issue in the subject, or counts them', () => {
    expect(renderEmail(digest).subject).toBe('ENG-42: leo commented');
    const three = { ...digest, total: 3, items: [item(1), item(2), item(3)] };
    expect(renderEmail(three).subject).toBe('3 unread notifications in Acme');
  });

  it('lists each row with its link, the rest by number, and where to turn it off', () => {
    const { text, html } = renderEmail({ ...digest, total: 6 });
    for (const part of [
      'ENG-42 Login fails',
      'leo commented',
      `${URL_BASE}/issue/ENG-42`,
      'and 5 more in your Inbox',
      `${URL_BASE}/inbox`,
      `${URL_BASE}/settings/account/notifications`,
    ]) {
      expect(text).toContain(part);
      expect(html).toContain(part);
    }
    // No remote content and no tracking: every address is a link on SURFACE_URL.
    expect(html).not.toMatch(/<img|<script|<link|src=|url\(/i);
    for (const [, href] of html.matchAll(/href="([^"]*)"/g)) {
      expect(href?.startsWith(`${URL_BASE}/`)).toBe(true);
    }
  });

  it('escapes names and titles, and lets no line break into the subject or a new line', () => {
    const rude = {
      ...item(1, '<img src=x onerror=1>\r\nBcc: eve@example.com'),
      what: 'a"<b>\ncommented',
    };
    const { subject, text, html } = renderEmail({
      ...digest,
      workspaceName: 'A&B\r\nSubject: x',
      items: [rude],
    });
    expect(subject).not.toMatch(/[\r\n]/);
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<b>');
    expect(html).toContain('&lt;img src=x onerror=1&gt; Bcc: eve@example.com');
    expect(html).toContain('A&amp;B');
    expect(text).not.toMatch(/^(Bcc|Subject):/m);
  });

  const smtpMailer = async (options: Parameters<typeof startFakeSmtp>[0] = {}) => {
    smtp = await startFakeSmtp(options);
    return createMailer(
      { url: `smtp://127.0.0.1:${smtp.port}`, from: 'Surface <surface@example.com>' },
      FAST,
    );
  };

  it('reaches the SMTP server as text and HTML', async () => {
    const mailer = await smtpMailer();
    expect((await attempt(mailer)).result).toBe('sent');
    mailer.close();
    expect(smtp?.messages[0]?.to).toEqual(['ada@example.com']);
    expect(smtp?.messages[0]?.raw).toMatch(/^Subject: ENG-42: leo commented$/m);
    expect(smtp?.messages[0]?.decoded).toContain('Login fails');
  });

  it('is queued behind account mail, with no queue retries', async () => {
    const send = vi.fn((..._args: unknown[]) => Promise.resolve('job-1'));
    await enqueueEmail({ send }, { query: vi.fn() } as unknown as PoolClient, key, job);
    expect(send.mock.calls[0]?.[2]).toMatchObject({ retryLimit: 0, priority: -1 });
  });

  it('is not sent when nothing may be shown any more, or when it is 15 minutes old', async () => {
    const hand = vi.fn(() => Promise.resolve({ ok: true as const, messageId: 'unused' }));
    const mailer: Mailer = { send: hand, close: () => undefined };
    const gone = await attempt(mailer, { compose: () => Promise.resolve(undefined) });
    const old = await attempt(mailer, { now: new Date(NOW.getTime() + 16 * 60_000) });
    expect([gone.result, old.result]).toEqual(['dropped', 'dropped']);
    expect(hand).not.toHaveBeenCalled();
    expect(old.requeue).not.toHaveBeenCalled();
  });

  it.each<[string, SmtpFailure]>([
    [
      'the connection was refused',
      { code: 'ESOCKET', command: 'CONN', message: 'connect ECONNREFUSED 127.0.0.1:25' },
    ],
    [
      'the greeting never came',
      { code: 'ETIMEDOUT', command: 'CONN', message: 'Greeting never received' },
    ],
    [
      'the recipient is busy',
      { code: 'EENVELOPE', command: 'RCPT', responseCode: 450, message: 'x' },
    ],
  ])('is tried again when %s', async (_, failure) => {
    const { result, requeue } = await attempt(refusing(failure));
    expect(result).toBe('retrying');
    expect(requeue).toHaveBeenCalledWith({ ...job, attempt: 1 }, 30);
  });

  it.each<[string, SmtpFailure]>([
    ['the server timed out', { code: 'ETIMEDOUT', command: 'CONN', message: 'Timeout' }],
    [
      'the connection closed',
      { code: 'ECONNECTION', command: 'CONN', message: 'Connection closed unexpectedly' },
    ],
    [
      'the message was refused for now',
      { code: 'EMESSAGE', command: 'DATA', responseCode: 451, message: 'x' },
    ],
  ])('is never tried again when the message may have arrived: %s', async (_, failure) => {
    const { result, requeue } = await attempt(refusing(failure));
    expect(result).toBe('failed');
    expect(requeue).not.toHaveBeenCalled();
  });

  it('tries again after a refusal before DATA on a real conversation, not after it', async () => {
    let mailer = await smtpMailer({ rcptReply: '450 4.2.1 Mailbox busy' });
    expect((await attempt(mailer)).result).toBe('retrying');
    mailer.close();
    await smtp?.close();
    mailer = await smtpMailer({ dataReply: '451 4.3.0 Try later' });
    expect((await attempt(mailer)).result).toBe('failed');
    mailer.close();
  });

  it('gives up after five tries', async () => {
    const failure = { code: 'EDNS', command: 'CONN', message: 'getaddrinfo ENOTFOUND mail' };
    const { result, requeue } = await attempt(refusing(failure), {
      attempted: { ...job, attempt: 5 },
    });
    expect(result).toBe('failed');
    expect(requeue).not.toHaveBeenCalled();
  });

  it('logs a failed send without the address or a title', async () => {
    const logs = captureLogs();
    const failure = { code: 'EENVELOPE', message: '450 <ada@example.com> busy: Login fails' };
    await attempt(refusing(failure), { log: pino({}, logs.stream) });
    expect(logs.text()).toContain('a digest is not retried');
    expect(logs.text()).not.toContain('ada@example.com');
    expect(logs.text()).not.toContain('Login fails');
  });

  it('logs a database error while building and queues it again, since nothing was sent', async () => {
    const logs = captureLogs();
    const boom = Object.assign(new Error('relation for ada@example.com'), { code: '57P01' });
    const { result, requeue } = await attempt(refusing({ message: 'unused' }), {
      compose: () => Promise.reject(boom),
      log: pino({}, logs.stream),
    });
    expect(result).toBe('retrying');
    expect(requeue).toHaveBeenCalledWith({ ...job, attempt: 1 }, 30);
    expect(logs.lines.find((line) => line['level'] === 50)).toMatchObject({
      userId: job.userId,
      code: '57P01',
    });
    expect(logs.text()).not.toContain('ada@example.com');
  });

  it('logs a digest that is lost because it could not be queued again', async () => {
    const logs = captureLogs();
    const failure = { code: 'EDNS', command: 'CONN', message: 'getaddrinfo ENOTFOUND mail' };
    const { result } = await attempt(refusing(failure), {
      log: pino({}, logs.stream),
      requeued: () => Promise.reject(Object.assign(new Error('down'), { code: 'ECONNREFUSED' })),
    });
    expect(result).toBe('failed');
    const lost = logs.lines.find((line) => line['level'] === 50);
    expect(lost).toMatchObject({ userId: job.userId, code: 'ECONNREFUSED' });
  });

  it('gets all five retries in before the digest is too old', async () => {
    const failure = { code: 'EDNS', command: 'CONN', message: 'getaddrinfo ENOTFOUND mail' };
    let attempted = job;
    let at = NOW.getTime();
    for (let n = 1; n <= 5; n++) {
      const { result, requeue } = await attempt(refusing(failure), {
        attempted,
        now: new Date(at),
      });
      expect(result, `retry ${n}`).toBe('retrying');
      const [next, delay] = requeue.mock.calls[0] ?? [];
      if (next === undefined || delay === undefined) throw new Error('not queued again');
      attempted = next;
      // Each attempt may itself wait out the connection timeout.
      at += (delay + 20) * 1000;
    }
    expect(at - NOW.getTime()).toBeLessThan(15 * 60_000);
  });

  it('says it gives up, not that it will retry, when the retry would be too late', async () => {
    const logs = captureLogs();
    const failure = { code: 'EDNS', command: 'CONN', message: 'getaddrinfo ENOTFOUND mail' };
    const { result, requeue } = await attempt(refusing(failure), {
      now: new Date(NOW.getTime() + 15 * 60_000 - 1000),
      log: pino({}, logs.stream),
    });
    expect(result).toBe('failed');
    expect(requeue).not.toHaveBeenCalled();
    expect(logs.text()).not.toContain('will retry');
  });
});
