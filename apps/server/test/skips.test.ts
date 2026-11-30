// The skip channel's check and bound (PLAN-022 S5, SPEC-022 §6.2 item 4, AC-12). No database:
// `isJsonbSafe` stands in for what Postgres' `jsonb` accepts.
import { describe, expect, it } from 'vitest';
import { SurfaceError } from '../src/executor/errors.js';
import {
  checkSkips,
  createSkipChannel,
  storableText,
  withIssueRefs,
  type RawSkip,
} from '../src/executor/skips.js';

/** `jsonb` rejects U+0000 and any lone surrogate (it can't encode one). */
function isJsonbSafe(text: string): boolean {
  return !text.includes(String.fromCharCode(0)) && !/\p{Surrogate}/u.test(text);
}

const bytes = (text: string) => new TextEncoder().encode(text).length;
const issues = { inputKey: 'issues' } as const;
const input = (n: number) => ({ issues: Array.from({ length: n }, (_, i) => `ENG-${i + 1}`) });
const skip = (index: number, extra: Partial<RawSkip> = {}): RawSkip => ({
  index,
  code: 'NOT_FOUND',
  message: 'gone',
  ...extra,
});

describe('storableText', () => {
  it('leaves short well-formed text alone', () => {
    expect(storableText('Issue "ENG-9" not found.')).toBe('Issue "ENG-9" not found.');
  });

  it('turns a NUL character into U+FFFD', () => {
    const out = storableText(`Status "a${String.fromCharCode(0)}b" not found.`);
    expect(out).toBe('Status "a�b" not found.');
    expect(isJsonbSafe(out)).toBe(true);
  });

  it('replaces a lone surrogate', () => {
    expect(isJsonbSafe(storableText(`x\uD800y`))).toBe(true);
    expect(isJsonbSafe(storableText(`x\uDC00`))).toBe(true);
  });

  it('cuts at a code point boundary to at most 240 bytes, the ellipsis included', () => {
    const out = storableText('é'.repeat(300));
    expect(bytes(out)).toBeLessThanOrEqual(240);
    expect(out.endsWith('…')).toBe(true);
    expect(isJsonbSafe(out)).toBe(true);
  });

  it('never splits an emoji at the cut', () => {
    for (let pad = 0; pad < 8; pad += 1) {
      const out = storableText(`${'a'.repeat(230 + pad)}${'😀'.repeat(5)}`);
      expect(bytes(out)).toBeLessThanOrEqual(240);
      expect(isJsonbSafe(out)).toBe(true);
    }
  });

  it('cuts a 320-character reference echoed in a status message', () => {
    const out = storableText(`Status "${'s'.repeat(320)}" not found in team ENG.`);
    expect(bytes(out)).toBeLessThanOrEqual(240);
    expect(out.endsWith('…')).toBe(true);
  });

  it('keeps text of exactly 240 bytes uncut', () => {
    const exact = 'a'.repeat(240);
    expect(storableText(exact)).toBe(exact);
  });
});

describe('checkSkips', () => {
  it('returns the entries with their code, message and path', () => {
    const list = [skip(2, { path: ['status'] }), skip(0, { path: ['addLabels', 1] })];
    expect(checkSkips('op', issues, input(3), list)).toEqual([
      { index: 2, code: 'NOT_FOUND', message: 'gone', path: ['status'] },
      { index: 0, code: 'NOT_FOUND', message: 'gone', path: ['addLabels', 1] },
    ]);
  });

  it('returns an empty list when nothing was skipped', () => {
    expect(checkSkips('op', issues, input(3), [])).toEqual([]);
  });

  it('refuses an index outside the input array', () => {
    expect(() => checkSkips('op', issues, input(3), [skip(3)])).toThrow(/outside/);
    expect(() => checkSkips('op', issues, input(3), [skip(-1)])).toThrow(/outside/);
    expect(() => checkSkips('op', issues, input(3), [skip(1.5)])).toThrow(/outside/);
  });

  it('refuses an index named twice', () => {
    expect(() => checkSkips('op', issues, input(3), [skip(1), skip(1)])).toThrow(/twice/);
  });

  it('refuses a path of more than 6 segments', () => {
    const long = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    expect(() => checkSkips('op', issues, input(1), [skip(0, { path: long })])).toThrow(/too long/);
    expect(checkSkips('op', issues, input(1), [skip(0, { path: long.slice(0, 6) })])).toHaveLength(
      1,
    );
  });

  it('refuses a path segment over 32 bytes, an empty one and a negative integer', () => {
    for (const segment of ['x'.repeat(33), '', -1, 1.5]) {
      expect(() => checkSkips('op', issues, input(1), [skip(0, { path: [segment] })])).toThrow(
        /path segment/,
      );
    }
    expect(checkSkips('op', issues, input(1), [skip(0, { path: ['x'.repeat(32)] })])).toHaveLength(
      1,
    );
  });

  it('refuses an input without the declared array', () => {
    expect(() => checkSkips('op', { inputKey: 'updates' }, input(1), [])).toThrow(/not an array/);
  });

  it('makes each message storable', () => {
    const [entry] = checkSkips('op', issues, input(1), [
      skip(0, { message: `a${String.fromCharCode(0)}${'é'.repeat(300)}` }),
    ]);
    expect(entry && bytes(entry.message)).toBeLessThanOrEqual(240);
    expect(entry && isJsonbSafe(entry.message)).toBe(true);
  });

  it('keeps 250 maximal entries under 100 KB when serialized', () => {
    const list = Array.from({ length: 250 }, (_, index) =>
      skip(index, {
        message: 'é'.repeat(400),
        path: ['f'.repeat(32), 1, 2, 3, 4, 5],
      }),
    );
    const checked = checkSkips('op', issues, input(250), list);
    expect(checked).toHaveLength(250);
    const result = { seq: 1, status: 'ok', lastSyncId: 1, skipped: checked };
    expect(bytes(JSON.stringify(result))).toBeLessThan(100_000);
  });

  it('does not put a message or a reference into the fault it throws', () => {
    const secret = 'Issue "SEC-77" not found in the private team';
    try {
      checkSkips('op', issues, input(1), [skip(5, { message: secret })]);
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain('SEC-77');
      expect(String(error)).not.toContain(secret);
    }
  });
});

describe('withIssueRefs', () => {
  it('echoes the reference exactly as it was sent, for issues', () => {
    const sent = { issues: ['  eng-4 ', 'ENG-5'] };
    const entries = checkSkips('op', issues, sent, [skip(0)]);
    expect(withIssueRefs('op', issues, sent, entries)).toEqual([
      { index: 0, code: 'NOT_FOUND', message: 'gone', issue: '  eng-4 ' },
    ]);
  });

  it('echoes the issue field of an update', () => {
    const updates = { inputKey: 'updates' } as const;
    const sent = { updates: [{ issue: 'ENG-1' }, { issue: 'eng-2' }] };
    const entries = checkSkips('op', updates, sent, [skip(1)]);
    expect(withIssueRefs('op', updates, sent, entries)[0]?.issue).toBe('eng-2');
  });

  it('does not run the echo through storableText', () => {
    const long = 'E'.repeat(320);
    const sent = { issues: [long] };
    const entries = checkSkips('op', issues, sent, [skip(0)]);
    expect(withIssueRefs('op', issues, sent, entries)[0]?.issue).toBe(long);
  });
});

describe('createSkipChannel', () => {
  it('records the code and message of the SurfaceError, and lists a copy', () => {
    const channel = createSkipChannel();
    channel.add(2, new SurfaceError('CONFLICT', 'ENG-2 was deleted.'), ['status']);
    const list = channel.list();
    expect(list).toEqual([
      { index: 2, code: 'CONFLICT', message: 'ENG-2 was deleted.', path: ['status'] },
    ]);
    expect(channel.list()).not.toBe(list);
  });

  it('starts empty: a new channel shares nothing with an earlier one', () => {
    const first = createSkipChannel();
    first.add(0, new SurfaceError('NOT_FOUND', 'x'));
    expect(createSkipChannel().list()).toEqual([]);
  });
});
