// PLAN-061 S4, SPEC-061 §4.6 (AC-10, AC-11): every answer fits its limit and is valid JSON; nothing
// inside a result is shortened; a saved change is always `ok: true`; every count is exact.
// `size.ts` is pure, so no server is needed. Skipped items come with PLAN-061 S5.
import { propertyParameters } from '@surface/config/properties';
import { DOC_MAX_BYTES, docJsonBytes } from '@surface/domain';
import { fieldsProblem, issueGet, shapeOutput } from '@surface/operations';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { ExecuteResult } from '../src/executor/execute.js';
import { byteLength, cutText, fitAnswer, type SizeContext } from '../src/mcp/size.js';

const ctx = (over: Partial<SizeContext> = {}): SizeContext => ({
  maxKb: 24,
  kind: 'query',
  operation: 'issue.list',
  correlationId: 'corr-1',
  ...over,
});

const text = fc.string({ unit: 'binary', maxLength: 3000 });
const issue = fc.record({
  path: fc.array(fc.oneof(fc.string({ maxLength: 20 }), fc.nat(50)), { maxLength: 4 }),
  message: text,
});
const candidate = fc.record({ id: fc.string({ maxLength: 40 }), label: text });
const errorAnswer = fc.record({
  code: fc.constantFrom('INVALID_INPUT', 'NOT_FOUND', 'FORBIDDEN', 'RATE_LIMITED', 'CONFLICT'),
  message: fc.string({ unit: 'binary', maxLength: 6000 }),
  retryAfter: fc.option(fc.nat(3600), { nil: undefined }),
  issues: fc.option(fc.array(issue, { maxLength: 80 }), { nil: undefined }),
  candidates: fc.option(fc.array(candidate, { maxLength: 80 }), { nil: undefined }),
  correlationId: fc.uuid(),
});
const maxKb = fc.integer({ min: 4, max: 512 });

describe('an error always fits (AC-10)', () => {
  // Items of very different sizes: a few large candidates and many tiny issues is what made a
  // counter overflow the limit once, so the sizes are mixed on purpose.
  const mixed = fc.record({
    candidates: fc.array(
      fc.record({
        id: fc.string({ maxLength: 8 }),
        label: fc.string({ minLength: 0, maxLength: 2500 }),
      }),
      { maxLength: 6 },
    ),
    issues: fc.array(fc.record({ path: fc.constant([]), message: fc.string({ maxLength: 3 }) }), {
      maxLength: 150,
    }),
    message: fc.string({ maxLength: 1500 }),
  });

  it('fits at every limit with a few large candidates and many small issues', () => {
    fc.assert(
      fc.property(mixed, maxKb, (value, limit) => {
        const sized = fitAnswer(
          { ok: false, error: { code: 'INVALID_INPUT', correlationId: 'c', ...value } },
          ctx({ maxKb: limit }),
        );
        expect(byteLength(sized.body)).toBeLessThanOrEqual(limit * 1024);
      }),
      propertyParameters({ seed: 61043, numRuns: 600 }, { full: true }),
    );
  });

  it('fits the case that overflowed by 9 bytes: three 1,500-byte candidates, 96 small issues, 4 KB', () => {
    const candidates = Array.from({ length: 3 }, (_, i) => ({
      id: `c${i}`,
      label: 'x'.repeat(1500),
    }));
    const issues = Array.from({ length: 96 }, () => ({ path: [], message: 'a' }));
    const sized = fitAnswer(
      {
        ok: false,
        error: { code: 'INVALID_INPUT', message: 'm', correlationId: 'c', candidates, issues },
      },
      ctx({ maxKb: 4 }),
    );
    expect(byteLength(sized.body)).toBeLessThanOrEqual(4096);
    expect(
      Reflect.get(Reflect.get(sized.body as object, 'error'), 'candidatesOmitted'),
    ).toBeGreaterThan(0);
  });

  it('keeps code, correlationId and retryAfter, keeps lists whole and in order, and counts what it dropped', () => {
    fc.assert(
      fc.property(errorAnswer, maxKb, (error, limit) => {
        const answer: ExecuteResult = { ok: false, error: { ...error } };
        const sized = fitAnswer(answer, ctx({ maxKb: limit }));
        expect(sized.isError).toBe(true);
        expect(byteLength(sized.body)).toBeLessThanOrEqual(limit * 1024);
        expect(JSON.parse(JSON.stringify(sized.body))).toEqual(sized.body);
        const out = Reflect.get(sized.body as object, 'error') as Record<string, unknown>;
        expect(out['code']).toBe(error.code);
        expect(out['correlationId']).toBe(error.correlationId);
        expect(out['retryAfter']).toBe(error.retryAfter);
        const message = out['message'] as string;
        expect(
          message === error.message ||
            (message.endsWith('…') && error.message.startsWith(message.slice(0, -1))),
        ).toBe(true);
        for (const key of ['candidates', 'issues'] as const) {
          const original = error[key] ?? [];
          const kept = (out[key] as unknown[] | undefined) ?? [];
          expect(kept).toEqual(original.slice(0, kept.length));
          const omitted = out[`${key}Omitted`];
          expect(omitted ?? 0).toBe(original.length - kept.length);
        }
      }),
      propertyParameters({ seed: 61041, numRuns: 400 }, { full: true }),
    );
  });

  it('cuts a message longer than 1 KB, ending with an ellipsis, and nothing shorter', () => {
    const long = 'é'.repeat(2000);
    const sized = fitAnswer(
      { ok: false, error: { code: 'NOT_FOUND', message: long, correlationId: 'c' } },
      ctx(),
    );
    const message = Reflect.get(Reflect.get(sized.body as object, 'error'), 'message') as string;
    expect(message.endsWith('…')).toBe(true);
    expect(byteLength(message)).toBeLessThanOrEqual(1024);
    expect(cutText('short', 1024)).toBe('short');
    expect(sized.tooLarge).toBe('error');
  });

  it('reports nothing as too large when an error fits as it is', () => {
    const sized = fitAnswer(
      { ok: false, error: { code: 'NOT_FOUND', message: 'No issue ENG-1.', correlationId: 'c' } },
      ctx(),
    );
    expect(sized.tooLarge).toBeUndefined();
  });
});

describe('a result is whole or left out (AC-10)', () => {
  const results = fc.record({
    text: fc.string({ unit: 'binary', maxLength: 200 }),
    pad: fc.integer({ min: 0, max: 700_000 }),
  });

  it('never shortens a result, and never turns a saved change into an error', () => {
    fc.assert(
      fc.property(
        results,
        maxKb,
        fc.constantFrom<'query' | 'mutation'>('query', 'mutation'),
        fc.option(fc.nat(10_000), { nil: undefined }),
        fc.boolean(),
        (value, limit, kind, lastSyncId, replayed) => {
          const result = { text: value.text, filler: 'x'.repeat(value.pad) };
          const answer: ExecuteResult = {
            ok: true,
            result,
            ...(lastSyncId === undefined ? {} : { lastSyncId }),
            ...(replayed ? { replayed: true as const } : {}),
          };
          const sized = fitAnswer(answer, ctx({ maxKb: limit, kind }));
          expect(byteLength(sized.body)).toBeLessThanOrEqual(limit * 1024);
          expect(JSON.parse(JSON.stringify(sized.body))).toEqual(sized.body);
          const fits = byteLength(answer) <= limit * 1024;
          if (fits) {
            expect(sized.body).toEqual(answer);
            expect(sized.tooLarge).toBeUndefined();
          } else if (kind === 'mutation') {
            // Saved: still a success, with everything but the result.
            expect(sized.isError).toBe(false);
            expect(sized.body).toMatchObject({ ok: true, resultOmitted: { reason: 'too_large' } });
            expect(Reflect.has(sized.body as object, 'result')).toBe(false);
            expect(Reflect.get(sized.body as object, 'lastSyncId')).toBe(lastSyncId);
            expect(Reflect.get(sized.body as object, 'replayed')).toBe(replayed ? true : undefined);
            expect(sized.tooLarge).toBe('mutation');
          } else {
            expect(sized.isError).toBe(true);
            expect(Reflect.get(Reflect.get(sized.body as object, 'error'), 'code')).toBe(
              'RESULT_TOO_LARGE',
            );
            expect(sized.tooLarge).toBe('query');
          }
        },
      ),
      propertyParameters({ seed: 61042, numRuns: 300 }, { full: true }),
    );
  });

  it('says the real size, rounded up, and the limit, and names maxKb only while 512 KB can help', () => {
    const answer = (kb: number): ExecuteResult => ({
      ok: true,
      result: { text: 'x'.repeat(kb * 1024) },
    });
    const small = fitAnswer(answer(60), ctx());
    const message = Reflect.get(Reflect.get(small.body as object, 'error'), 'message') as string;
    expect(message).toMatch(/^This result is 61 KB and the limit is 24 KB\./);
    expect(message).toContain('set maxKb to 61 or more');
    const huge = fitAnswer(answer(600), ctx({ maxKb: 512 }));
    const hugeMessage = Reflect.get(Reflect.get(huge.body as object, 'error'), 'message') as string;
    expect(hugeMessage).toMatch(/limit is 512 KB/);
    expect(hugeMessage).not.toContain('maxKb to');
  });

  it('keeps deprecation, and tells the caller not to run the change again', () => {
    const sized = fitAnswer(
      {
        ok: true,
        result: { text: 'x'.repeat(30_000) },
        deprecation: { replacedBy: 'issue.update' },
      },
      ctx({ kind: 'mutation' }),
    );
    expect(sized.body).toMatchObject({
      deprecation: { replacedBy: 'issue.update' },
      resultOmitted: { hint: expect.stringContaining('Don’t run it again') as string },
    });
  });

  it('treats an operation the catalog doesn’t know as a change, so a saved change is never an error', () => {
    const sized = fitAnswer(
      { ok: true, result: { text: 'x'.repeat(30_000) } },
      ctx({ kind: undefined }),
    );
    expect(sized.isError).toBe(false);
  });
});

describe('the longest description (AC-11)', () => {
  // Quotes escape to two bytes each, so the document is as large as it can be and heavy to escape.
  const docOfBytes = (bytes: number) => {
    const make = (n: number, extra = '') => ({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '"'.repeat(n) + extra }] }],
    });
    const overhead = docJsonBytes(make(0));
    const n = Math.floor((bytes - overhead) / 2);
    const doc = make(n, (bytes - overhead) % 2 === 1 ? 'a' : '');
    return doc;
  };
  const doc = docOfBytes(DOC_MAX_BYTES.description);
  const stored = {
    id: '0198f9e0-0000-7000-8000-000000000001',
    identifier: 'ENG-1',
    title: 'Long',
    version: 3,
    description: {
      markdown: '"'.repeat(DOC_MAX_BYTES.description / 2),
      json: doc,
    },
  };

  it('is exactly the maximum size', () => {
    expect(docJsonBytes(doc)).toBe(DOC_MAX_BYTES.description);
  });

  it('is RESULT_TOO_LARGE by default, with a message that shows the way out', () => {
    const whole = fitAnswer({ ok: true, result: stored }, ctx({ operation: 'issue.get' }));
    expect(Reflect.get(Reflect.get(whole.body as object, 'error'), 'code')).toBe(
      'RESULT_TOO_LARGE',
    );
    // The message for issue.get shows the way out.
    expect(Reflect.get(Reflect.get(whole.body as object, 'error'), 'message')).toContain(
      '"description.json"',
    );
  });

  it('comes back whole, equal to the stored document, with fields version and description.json at 512 KB', () => {
    const fields = ['version', 'description.json'];
    // The real output schema must accept these paths.
    expect(fieldsProblem(issueGet, fields)).toBeUndefined();
    const result = shapeOutput(issueGet, stored, fields);
    const sized = fitAnswer({ ok: true, result }, ctx({ operation: 'issue.get', maxKb: 512 }));
    expect(sized.isError).toBe(false);
    expect(Reflect.get(Reflect.get(sized.body as object, 'result'), 'version')).toBe(3);
    expect(
      Reflect.get(Reflect.get(Reflect.get(sized.body as object, 'result'), 'description'), 'json'),
    ).toEqual(doc);
    expect(byteLength(sized.body)).toBeLessThanOrEqual(512 * 1024);
  });
});
