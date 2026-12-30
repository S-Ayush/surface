// SPEC-040 AC-12 (§6.1; PLAN-040 S8): the digest email. What it says, that nothing from a name or
// a title is markup or a header, that it is never retried and that its logs hold no title or
// address. The SMTP server is the fake one on 127.0.0.1.
import type { PoolClient } from 'pg';
import { pino } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { enqueueEmail, processEmailJob, type EmailJob, type JobSender } from '../src/mail/job.js';
import { emailSealKey, seal } from '../src/mail/seal.js';
import { createMailer } from '../src/mail/smtp.js';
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
const job: EmailJob = { ...digest, to: 'ada@example.com', items: [item(42)] };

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

  it('reaches the SMTP server as text and HTML', async () => {
    smtp = await startFakeSmtp();
    const mailer = createMailer(
      { url: `smtp://127.0.0.1:${smtp.port}`, from: 'Surface <surface@example.com>' },
      { connectionMs: 2000, greetingMs: 2000, socketMs: 2000 },
    );
    const sealed = seal(key, JSON.stringify(job));
    const result = await processEmailJob(
      { id: 'job-1', data: { sealed }, retryCount: 0 },
      { mailer, key, log: pino({ level: 'silent' }) },
    );
    mailer.close();
    expect(result.status).toBe('sent');
    expect(smtp.messages[0]?.to).toEqual(['ada@example.com']);
    expect(smtp.messages[0]?.raw).toMatch(/^Subject: ENG-42: leo commented$/m);
    expect(smtp.messages[0]?.decoded).toContain('Login fails');
  });

  it('is queued with no retries, so it is never sent twice', async () => {
    const send = vi.fn((..._args: unknown[]) => Promise.resolve('job-1'));
    await enqueueEmail({ send }, { query: vi.fn() } as unknown as PoolClient, key, job);
    expect(send.mock.calls[0]?.[2]).toMatchObject({ retryLimit: 0 });
  });

  it('logs a failed send without the address or a title, and calls it final', async () => {
    const logs = captureLogs();
    const mailer = {
      send: () =>
        Promise.resolve({
          ok: false as const,
          permanent: false,
          failure: { code: 'EENVELOPE', message: '450 <ada@example.com> busy: Login fails' },
        }),
      close: () => undefined,
    };
    const sealed = seal(key, JSON.stringify(job));
    await expect(
      processEmailJob(
        { id: 'job-1', data: { sealed }, retryCount: 0 },
        { mailer, key, log: pino({}, logs.stream) },
      ),
    ).rejects.toThrow('SMTP send failed');
    expect(logs.text()).toContain('a digest is not retried');
    expect(logs.text()).not.toContain('ada@example.com');
    expect(logs.text()).not.toContain('Login fails');
  });
});
