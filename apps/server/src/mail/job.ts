/**
 * The `email-send` queue (PLAN-001 S4, ADR-0010). A request never talks to the SMTP server: it
 * enqueues a job **on its own transaction's connection**, so the email goes out only if the
 * transaction commits, and a slow or failing SMTP server never holds a request or a lock. The
 * worker sends it and retries with backoff while the failure may pass.
 *
 * The job table works as the outbox here, not `event_outbox`: those rows are a public event
 * contract (webhooks, events.md), and an email job carries a credential (the link's token). The
 * payload is sealed (`seal.ts`), so the queue never holds a readable link.
 */
import { NOTIFICATION_ROW_LIMIT } from '@surface/domain';
import type { PoolClient } from 'pg';
import type { Job, PgBoss, QueueOptions } from 'pg-boss';
import type { Logger } from 'pino';
import { z } from 'zod';
import { loggableError } from '../executor/log-error.js';
import { emailSealKey, seal, unseal, type SealKey } from './seal.js';
import {
  createMailer,
  maskSecrets,
  type Mailer,
  type MailerTimeouts,
  type SmtpFailure,
  type SmtpSettings,
} from './smtp.js';
import { errorCodeOf, type RecordEmail } from './status.js';
import { renderEmail, type DigestEmail } from './templates.js';

export const EMAIL_QUEUE = 'email-send';

/**
 * Retry policy (a digest has none, SPEC-040 §6.1): 5 retries with jittered exponential backoff from 15 s, capped at 5 min (roughly
 * 4–12 minutes in all), then the job fails; the last attempt logs an error. Delivery is at least
 * once: a lost `250` reply or an attempt that outlives `expireInSeconds` can send a duplicate.
 */
export const EMAIL_QUEUE_OPTIONS = {
  retryLimit: 5,
  retryDelay: 15,
  retryBackoff: true,
  retryDelayMax: 300,
  /** One attempt never runs longer than this (the mailer's own timeouts are shorter). */
  expireInSeconds: 120,
  /** Settled jobs go after a day; their payload is sealed anyway. */
  deleteAfterSeconds: 24 * 60 * 60,
} as const satisfies QueueOptions;

const Link = z.url({ protocol: /^https?$/ });
const Name = z.string().trim().min(1).max(200);

/** One email to send. Validated when enqueued and again when the worker opens it. */
export const EmailJobSchema = z.discriminatedUnion('template', [
  z.object({ template: z.literal('magicLink'), to: z.email(), workspaceName: Name, link: Link }),
  z.object({
    template: z.literal('passwordReset'),
    to: z.email(),
    workspaceName: Name,
    link: Link,
  }),
  z.object({
    template: z.literal('invite'),
    to: z.email(),
    workspaceName: Name,
    inviterName: Name,
    link: Link,
  }),
  z.object({ template: z.literal('test'), to: z.email(), workspaceName: Name, link: Link }),
  /**
   * A digest waits as ids only: what it says is read when it is sent (SPEC-040 §6.1), so nothing
   * the person can no longer see, and no title or address, is in the queue.
   */
  z.object({
    template: z.literal('digest'),
    userId: z.uuid(),
    queuedAt: z.iso.datetime(),
    attempt: z.number().int().min(0).default(0),
    link: Link,
    settingsLink: Link,
    rows: z
      .array(z.object({ id: z.uuid(), at: z.iso.datetime() }))
      .min(1)
      .max(NOTIFICATION_ROW_LIMIT),
  }),
]);
export type EmailJob = z.infer<typeof EmailJobSchema>;
export type DigestJob = Extract<EmailJob, { template: 'digest' }>;

/** A digest older than this is dropped: its moment has passed. */
export const DIGEST_MAX_AGE_MS = 15 * 60_000;
/**
 * Seconds before each retry of a digest the server certainly did not take, or that could not be
 * built. They add up to well under `DIGEST_MAX_AGE_MS`, with room for the attempts themselves.
 */
const DIGEST_RETRY_DELAYS = [30, 60, 120, 180, 300] as const;
/** Below account mail (priority 0): a sign-in link never waits behind digests. */
const DIGEST_SEND_OPTIONS = { retryLimit: 0, priority: -1 } as const;

/** How the worker turns a queued digest into mail, and puts it back to try again. */
export interface DigestDelivery {
  /** The mail as the person may see it now; `undefined` when there is nothing to send. */
  compose(job: DigestJob): Promise<{ to: string; email: DigestEmail } | undefined>;
  requeue(job: DigestJob, delaySeconds: number): Promise<void>;
}

const PRE_DATA = new Set(['EHLO', 'LHLO', 'HELO', 'STARTTLS', 'AUTH', 'MAIL', 'RCPT']);

/**
 * Whether the server certainly did not take the message, so sending again can't repeat it: no
 * connection, no greeting, or a refusal before `DATA`. A timeout or a dropped connection says
 * `CONN` whenever it happens, so those count as maybe delivered.
 */
function certainlyNotAccepted({ code, command, responseCode, message }: SmtpFailure): boolean {
  if (code === 'EDNS' || code === 'ETLS') return true;
  if (
    /^(connect |getaddrinfo |Connection timeout$|Greeting never|Invalid greeting)/.test(message)
  ) {
    return true;
  }
  return responseCode !== undefined && PRE_DATA.has(command ?? '');
}

/** What the queue stores: nothing but the sealed email. */
const SealedPayload = z.object({ sealed: z.string() });
export type SealedPayload = z.infer<typeof SealedPayload>;

/** The part of pg-boss that enqueues. */
export type JobSender = Pick<PgBoss, 'send'>;

/**
 * Queues `email` on `client`, the request transaction's connection: it is sent only once that
 * transaction commits, and never if it rolls back. Returns the job id. A connection, never the
 * pool: on the pool the job would commit at once, whatever the request does.
 */
export async function enqueueEmail(
  sender: JobSender,
  client: PoolClient,
  key: SealKey,
  email: EmailJob,
): Promise<string | null> {
  const valid = EmailJobSchema.parse(email);
  const data: SealedPayload = { sealed: seal(key, JSON.stringify(valid)) };
  return sender.send(EMAIL_QUEUE, data, {
    // A digest is never sent twice (SPEC-040 §6.1): an interrupted send is not retried.
    ...(valid.template === 'digest' ? DIGEST_SEND_OPTIONS : {}),
    db: { executeSql: (text, values) => client.query(text, values) },
  });
}

export type EmailJobResult =
  | { readonly status: 'sent'; readonly messageId: string }
  /** The SMTP server refused it for good; retrying would not help. */
  | { readonly status: 'rejected' }
  /** A digest with nothing left to show, or too old. */
  | { readonly status: 'dropped' }
  /** A digest the server certainly did not take, queued again. */
  | { readonly status: 'retrying' }
  /** The payload could not be opened (another `SESSION_SECRET`, or not an email job). */
  | { readonly status: 'unreadable' };

export interface EmailWorkerDeps {
  readonly mailer: Mailer;
  readonly key: SealKey;
  readonly log: Logger;
  /** Keeps how the send went, for the System page. Default: nothing is kept. */
  readonly record?: RecordEmail;
  /** Needed for `digest` jobs: without it one is dropped. */
  readonly digest?: DigestDelivery;
  readonly clock?: () => Date;
}

/** The job as pg-boss hands it over; `retryCount` is 0 on the first attempt. */
export interface EmailJobAttempt {
  readonly id: string;
  readonly data: unknown;
  readonly retryCount: number;
}

/**
 * Sends one job's email. Throws on a failure that may pass (connection, timeout, 4xx), so
 * pg-boss retries; the error names only the SMTP error code, since pg-boss stores it.
 */
export async function processEmailJob(
  job: EmailJobAttempt,
  deps: EmailWorkerDeps,
): Promise<EmailJobResult> {
  const { mailer, key, log, record } = deps;
  const queued = openPayload(job.data, key);
  if (queued === undefined) {
    log.error(
      { jobId: job.id },
      'email job could not be opened; was SESSION_SECRET changed? The email was not sent',
    );
    return { status: 'unreadable' };
  }
  const attempt = queued.template === 'digest' ? queued.attempt + 1 : job.retryCount + 1;
  const context = { jobId: job.id, template: queued.template, attempt };
  let email: ComposedEmail | undefined;
  if (queued.template !== 'digest') email = queued;
  else {
    let broke: string | undefined;
    try {
      email = await composeNow(queued, deps, context);
    } catch (error) {
      broke = errorCode(error);
      log.error(
        { ...context, userId: queued.userId, code: broke },
        'the digest could not be built',
      );
    }
    if (broke !== undefined) {
      // Nothing was handed to SMTP, so trying again can't repeat it.
      if (await requeueDigest(queued, deps, context)) return { status: 'retrying' };
      // The code only: pg-boss stores what is thrown, and the cause may quote an address.
      throw new Error(`digest not built (${broke})`);
    }
  }
  if (email === undefined) return { status: 'dropped' };
  const content = email.template === 'digest' ? email.email : email;
  const outcome = await mailer.send({ to: email.to, ...renderEmail(content) });
  try {
    await record?.(
      outcome.ok ? { ok: true } : { ok: false, code: errorCodeOf(outcome.failure.code) },
    );
  } catch (error) {
    // The email's fate is what matters: a status that can't be kept never sends it twice.
    log.warn({ ...context, err: loggableError(error) }, 'could not record how the email went');
  }
  if (outcome.ok) {
    log.info({ ...context, messageId: outcome.messageId }, 'email sent');
    return { status: 'sent', messageId: outcome.messageId };
  }
  // A server's reply can quote what it refused: never log the link or its token (rule 6). The
  // recipient's address may still appear, as SMTP replies routinely quote it; a digest's is
  // masked, with the titles in it (SPEC-040 §6.1).
  const smtp = maskSecrets(outcome.failure, [
    ...linkSecrets(content.link),
    ...(content.template === 'digest' ? [email.to, ...content.items.map((i) => i.title)] : []),
  ]);
  if (outcome.permanent) {
    log.error({ ...context, smtp }, 'the SMTP server refused the email');
    return { status: 'rejected' };
  }
  const failed = new Error(`SMTP send failed (${outcome.failure.code ?? 'unknown error'})`);
  if (queued.template === 'digest') {
    if (certainlyNotAccepted(outcome.failure) && (await requeueDigest(queued, deps, context))) {
      log.warn({ ...context, smtp }, 'email not sent yet; will retry');
      return { status: 'retrying' };
    }
    log.error({ ...context, smtp }, 'email not sent; a digest is not retried after this');
    throw failed;
  }
  if (job.retryCount >= EMAIL_QUEUE_OPTIONS.retryLimit) {
    log.error({ ...context, smtp }, 'email not sent; gave up after the last retry');
  } else {
    log.warn({ ...context, smtp }, 'email not sent yet; will retry');
  }
  throw failed;
}

type ComposedEmail =
  Exclude<EmailJob, DigestJob> | { template: 'digest'; to: string; email: DigestEmail };

/** A database or queue error's code: its message may quote an address or a title. */
function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string') return code;
  return error instanceof Error ? error.name : 'unknown';
}

/**
 * Queues the digest again for its next try, unless its tries or its time have run out. A new job,
 * not a pg-boss retry: those also follow a crash, which may come after `DATA`.
 */
async function requeueDigest(
  queued: DigestJob,
  { digest, log, clock = () => new Date() }: EmailWorkerDeps,
  context: object,
): Promise<boolean> {
  const delay = DIGEST_RETRY_DELAYS[queued.attempt];
  const sendAt = clock().getTime() + (delay ?? 0) * 1000;
  if (delay === undefined || digest === undefined) return false;
  if (sendAt - Date.parse(queued.queuedAt) > DIGEST_MAX_AGE_MS) return false;
  try {
    await digest.requeue({ ...queued, attempt: queued.attempt + 1 }, delay);
    return true;
  } catch (error) {
    const failure = { ...context, userId: queued.userId, code: errorCode(error) };
    log.error(failure, 'the digest is lost: it could not be queued again');
    return false;
  }
}

/** The digest as it may be sent now: who may see what is read here, right before SMTP. */
async function composeNow(
  queued: DigestJob,
  { digest, log, clock = () => new Date() }: EmailWorkerDeps,
  context: object,
): Promise<{ template: 'digest'; to: string; email: DigestEmail } | undefined> {
  if (clock().getTime() - Date.parse(queued.queuedAt) > DIGEST_MAX_AGE_MS) {
    log.warn(context, 'digest dropped: it waited too long to be sent');
    return undefined;
  }
  const composed = await digest?.compose(queued);
  if (composed === undefined) log.info(context, 'digest dropped: nothing left to send');
  return composed && { template: 'digest', ...composed };
}

/** The link and the parts of it that carry its token (a query value or the last path segment). */
function linkSecrets(link: string): string[] {
  const url = new URL(link);
  const segment = url.pathname.split('/').at(-1) ?? '';
  const parts = [...url.searchParams.values(), segment, decodeSafe(segment)];
  // Short parts are words like `reset`, not tokens.
  return [link, ...parts.filter((part) => part.length >= 12)];
}

function decodeSafe(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

function openPayload(data: unknown, key: SealKey): EmailJob | undefined {
  const payload = SealedPayload.safeParse(data);
  if (!payload.success) return undefined;
  const plain = unseal(key, payload.data.sealed);
  if (plain === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(plain);
  } catch {
    return undefined;
  }
  const email = EmailJobSchema.safeParse(parsed);
  return email.success ? email.data : undefined;
}

export interface EmailWorkerOptions {
  readonly smtp: SmtpSettings;
  readonly sessionSecret: string;
  readonly log: Logger;
  /** Seconds between polls when the queue is idle (tests make it short). */
  readonly pollingIntervalSeconds?: number;
  readonly timeouts?: MailerTimeouts;
  readonly record?: RecordEmail;
  /** Builds a queued digest at send time (SPEC-040 §6.1). */
  readonly composeDigest?: DigestDelivery['compose'];
}

/** Creates the queue. Every process that enqueues needs it, so the `web` role too. */
export async function createEmailQueue(boss: Pick<PgBoss, 'createQueue'>): Promise<void> {
  await boss.createQueue(EMAIL_QUEUE, EMAIL_QUEUE_OPTIONS);
}

export interface EmailWorker {
  /** Stops taking jobs (an email being sent finishes first). `boss.stop()` also covers it. */
  stop(): Promise<void>;
}

/** Starts sending queued emails (the `all` and `worker` roles, with SMTP configured). */
export async function startEmailWorker(
  boss: Pick<PgBoss, 'createQueue' | 'work' | 'offWork' | 'send'>,
  {
    smtp,
    sessionSecret,
    log,
    pollingIntervalSeconds = 2,
    timeouts,
    record,
    composeDigest,
  }: EmailWorkerOptions,
): Promise<EmailWorker> {
  const mailer = createMailer(smtp, timeouts);
  const deps: EmailWorkerDeps = {
    mailer,
    key: emailSealKey(sessionSecret),
    log: log.child({ component: 'mail' }),
    ...(record ? { record } : {}),
    ...(composeDigest
      ? {
          digest: {
            compose: composeDigest,
            requeue: async (job, startAfter) => {
              const data: SealedPayload = { sealed: seal(deps.key, JSON.stringify(job)) };
              await boss.send(EMAIL_QUEUE, data, { ...DIGEST_SEND_OPTIONS, startAfter });
            },
          } satisfies DigestDelivery,
        }
      : {}),
  };
  await createEmailQueue(boss);
  await boss.work(
    EMAIL_QUEUE,
    { pollingIntervalSeconds, batchSize: 1 },
    // One job per call (`batchSize: 1`); the result is stored as the job's output.
    async ([job]: Job<unknown>[]) => (job === undefined ? undefined : processEmailJob(job, deps)),
  );
  return {
    stop: async () => {
      await boss.offWork(EMAIL_QUEUE);
      mailer.close();
    },
  };
}
