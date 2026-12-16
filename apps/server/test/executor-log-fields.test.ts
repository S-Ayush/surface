// PLAN-023 S4 (AC-25, the `logFields` part). NOT RUN (M2 test pause).
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { logFieldsOf, type LogSeen } from '../src/executor/execute.js';
import { captureLogs } from './helpers.js';

type Def = NonNullable<Parameters<typeof logFieldsOf>[0]>;

/** A definition as far as `logFieldsOf` reads one. */
function defWith(logFields: (input: unknown, output: unknown) => object): Def {
  return { name: 'fake.search', logFields } as unknown as Def;
}

const logs = captureLogs();
const log = pino({ level: 'trace' }, logs.stream);
const answered: LogSeen = { parsed: { input: { query: 'salary' } }, output: { nodes: [1, 2] } };

describe('logFieldsOf', () => {
  it('gives the hook the parsed input and, on success, the output', () => {
    const calls: unknown[][] = [];
    const def = defWith((input, output) => {
      calls.push([input, output]);
      return { queryLength: 6, resultCount: 2 };
    });
    expect(logFieldsOf(def, answered, true, log)).toEqual({ queryLength: 6, resultCount: 2 });
    expect(calls).toEqual([[{ query: 'salary' }, { nodes: [1, 2] }]]);
  });

  it('gives a failed call’s hook no output', () => {
    const outputs: unknown[] = [];
    const def = defWith((_input, output) => {
      outputs.push(output);
      return { queryLength: 6 };
    });
    expect(logFieldsOf(def, answered, false, log)).toEqual({ queryLength: 6 });
    expect(outputs).toEqual([undefined]);
  });

  it('keeps only the declared keys, and only numbers and booleans', () => {
    const def = defWith(() => ({ queryLength: 'salary', resultCount: 2, query: 'salary' }));
    expect(logFieldsOf(def, answered, true, log)).toEqual({ resultCount: 2 });
  });

  it('is not called when the input never parsed', () => {
    let called = false;
    const def = defWith(() => {
      called = true;
      return {};
    });
    expect(logFieldsOf(def, {}, false, log)).toBeUndefined();
    expect(called).toBe(false);
  });

  it('logs a throwing hook without its error text', () => {
    const def = defWith(() => {
      throw new Error('salary of Ada');
    });
    expect(logFieldsOf(def, answered, true, log)).toBeUndefined();
    expect(logs.text()).toContain('logFields failed');
    expect(logs.text()).not.toContain('salary of Ada');
  });
});
