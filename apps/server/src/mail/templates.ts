/**
 * The emails Surface sends (PLAN-001 S4): a magic link, a password reset and an invite
 * (SPEC-001 §3.2–3.4), and the notification digest (SPEC-040 §6.1). Each has an HTML body and a plain-text alternative.
 *
 * The HTML is plain on purpose: inline styles only, no images, fonts or anything else loaded
 * from elsewhere (CLAUDE.md rule 5; mail clients block remote content anyway). Every value is
 * escaped, because names come from users.
 */

import { LINK_LIFETIME_TEXT } from '@surface/domain';

/** How long each link works; the web pages say the same (`@surface/domain`). */
export { LINK_LIFETIME_TEXT };

export interface MagicLinkEmail {
  readonly template: 'magicLink';
  readonly workspaceName: string;
  readonly link: string;
}

export interface PasswordResetEmail {
  readonly template: 'passwordReset';
  readonly workspaceName: string;
  readonly link: string;
}

export interface InviteEmail {
  readonly template: 'invite';
  readonly workspaceName: string;
  readonly inviterName: string;
  readonly link: string;
}

/** `system.sendTestEmail` (SPEC-072 §6): the link opens the System page. */
export interface TestEmail {
  readonly template: 'test';
  readonly workspaceName: string;
  readonly link: string;
}

/** One notification in the digest: names and titles only, never comment or description text. */
export interface DigestItem {
  /** `ENG-42`; a project has none. */
  readonly identifier?: string | undefined;
  readonly title: string;
  /** "Leo commented". */
  readonly what: string;
  readonly link: string;
}

/** SPEC-040 §6.1: what the person has not read. */
export interface DigestEmail {
  readonly template: 'digest';
  readonly workspaceName: string;
  /** The Inbox. */
  readonly link: string;
  /** Where to turn the email off. */
  readonly settingsLink: string;
  /** Unread notifications this email covers; `items` holds the newest of them. */
  readonly total: number;
  readonly items: readonly DigestItem[];
}

export type EmailContent =
  MagicLinkEmail | PasswordResetEmail | InviteEmail | TestEmail | DigestEmail;

export interface RenderedEmail {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

interface Layout {
  readonly subject: string;
  /** Paragraphs before the button. */
  readonly lead: readonly string[];
  readonly action: string;
  readonly link: string;
  /** Paragraphs after the button. */
  readonly after: readonly string[];
}

export function renderEmail(email: EmailContent): RenderedEmail {
  return email.template === 'digest' ? renderDigest(email) : render(layout(email));
}

function layout(email: Exclude<EmailContent, DigestEmail>): Layout {
  const workspace = email.workspaceName;
  switch (email.template) {
    case 'magicLink':
      return {
        subject: `Your login link for ${workspace}`,
        lead: [`Use this link to log in to ${workspace} on Surface.`],
        action: 'Log in',
        link: email.link,
        after: [
          `The link works once, for ${LINK_LIFETIME_TEXT.magicLink}. Asking for a new one turns this one off.`,
          'If you did not ask for it, ignore this email: nobody can log in without the link.',
        ],
      };
    case 'passwordReset':
      return {
        subject: `Reset your password for ${workspace}`,
        lead: [`Use this link to choose a new password for ${workspace} on Surface.`],
        action: 'Choose a new password',
        link: email.link,
        after: [
          `The link works once, for ${LINK_LIFETIME_TEXT.passwordReset}. Setting a new password logs you out everywhere else.`,
          'If you did not ask for it, ignore this email: your password stays the same.',
        ],
      };
    case 'invite':
      return {
        subject: `${email.inviterName} invited you to ${workspace}`,
        lead: [`${email.inviterName} invited you to join ${workspace} on Surface.`],
        action: 'Accept the invite',
        link: email.link,
        after: [`The invite works for ${LINK_LIFETIME_TEXT.invite}.`],
      };
    case 'test':
      return {
        subject: `Test email from ${workspace}`,
        lead: [`Email from ${workspace} on Surface works.`],
        action: 'Open system status',
        link: email.link,
        after: ['An Admin of this workspace asked for it, to this address only.'],
      };
  }
}

// Names and titles come from users: a line break in one never reaches a header or starts a line.
const oneLine = (value: string): string => value.replace(/\s+/g, ' ').trim();

const paragraph = (body: string) =>
  `<p style="margin:0 0 16px;font-size:15px;line-height:22px;color:#1f2328">${body}</p>`;

const button = (link: string, action: string) =>
  `<p style="margin:0 0 16px"><a href="${escapeHtml(link)}" ` +
  'style="display:inline-block;padding:10px 16px;border-radius:6px;background:#5e6ad2;' +
  `color:#ffffff;font-size:15px;font-weight:600;text-decoration:none">${escapeHtml(action)}</a></p>`;

const page = (subject: string, body: readonly string[]): string =>
  [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(subject)}</title></head>`,
    '<body style="margin:0;padding:24px;background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Helvetica,Arial,sans-serif">',
    '<div style="max-width:480px;margin:0 auto">',
    ...body,
    '</div></body></html>',
    '',
  ].join('\n');

function renderDigest(email: DigestEmail): RenderedEmail {
  const { total, items, link, settingsLink } = email;
  const workspace = oneLine(email.workspaceName);
  const rows = items.map((item) => ({
    link: item.link,
    head: item.identifier ?? oneLine(item.title),
    name: oneLine(`${item.identifier ?? ''} ${item.title}`),
    what: oneLine(item.what),
  }));
  const [only] = rows;
  const unread = total === 1 ? 'an unread notification' : `${total} unread notifications`;
  const subject = oneLine(
    total === 1 && only !== undefined
      ? `${only.head}: ${only.what}`
      : `${total} unread notifications in ${workspace}`,
  );
  const lead = `You have ${unread} in ${workspace}.`;
  const more = total > rows.length ? [`and ${total - rows.length} more in your Inbox`] : [];
  const why = 'You get this because email notifications are on.';
  const text =
    [
      lead,
      ...rows.map((row) => `${row.name}\n${row.what}\n${row.link}`),
      ...more,
      `Open your Inbox: ${link}`,
      `${why} Turn them off: ${settingsLink}`,
    ].join('\n\n') + '\n';
  const anchor = (href: string, label: string, style: string) =>
    `<a href="${escapeHtml(href)}" style="${style}">${escapeHtml(label)}</a>`;
  const html = page(subject, [
    paragraph(escapeHtml(lead)),
    ...rows.map(
      (row) =>
        '<div style="border-top:1px solid #d8dee4;padding:12px 0;font-size:15px;line-height:22px;word-break:break-word">' +
        anchor(row.link, row.name, 'color:#1f2328;font-weight:600;text-decoration:none') +
        `<br><span style="color:#59636e">${escapeHtml(row.what)}</span></div>`,
    ),
    ...more.map((line) => paragraph(escapeHtml(line))),
    button(link, 'Open your Inbox'),
    '<p style="margin:0;font-size:13px;line-height:20px;color:#59636e">' +
      `${escapeHtml(why)} ${anchor(settingsLink, 'Turn them off', 'color:#5e6ad2')}.</p>`,
  ]);
  return { subject, text, html };
}

function render({ subject: rawSubject, lead, action, link, after }: Layout): RenderedEmail {
  const subject = oneLine(rawSubject);
  const text = [...lead, `${action}: ${link}`, ...after].join('\n\n') + '\n';

  // The bare link too, for clients that strip buttons and for copying.
  const fallback = paragraph(
    `Or open this link: <a href="${escapeHtml(link)}" style="color:#5e6ad2;word-break:break-all">${escapeHtml(link)}</a>`,
  );
  const html = page(subject, [
    ...lead.map((line) => paragraph(escapeHtml(line))),
    button(link, action),
    fallback,
    ...after.map((line) => paragraph(escapeHtml(line))),
  ]);

  return { subject, text, html };
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}
