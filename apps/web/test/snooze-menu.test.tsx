/**
 * @vitest-environment jsdom
 */
// SPEC-040 §4.5, §7 (PLAN-040 S6): the snooze choices and a date and time of your own.
import { snoozeUntil } from '@surface/domain';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SnoozeMenu } from '../src/features/inbox/SnoozeMenu.js';
import { installDomShims } from './issue-fixtures.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeAll(installDomShims);

const NOW = new Date(2026, 11, 30, 10, 0);

let unmount: (() => void) | undefined;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  unmount?.();
  unmount = undefined;
  vi.useRealTimers();
});

const wait = () => act(() => vi.advanceTimersByTimeAsync(50));

async function open(snoozed = false) {
  const picked: (Date | null)[] = [];
  const onClose = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  act(() => {
    root.render(
      <SnoozeMenu open snoozed={snoozed} onClose={onClose} onPick={(at) => picked.push(at)} />,
    );
  });
  await wait();
  unmount = () => {
    act(() => root.unmount());
    host.remove();
  };
  const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  const choose = async (label: string) => {
    const option = options().find((entry) => entry.textContent?.startsWith(label));
    act(() => option?.click());
    await wait();
  };
  const type = async (value: string) => {
    const field = document.querySelector<HTMLInputElement>('input[aria-label="Time"]');
    // React ignores a value set through its own tracked setter, so the prototype's is used.
    act(() => {
      if (field === null) return;
      Reflect.set(Object.getPrototypeOf(field) as object, 'value', value, field);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await wait();
  };
  const submit = async () => {
    act(() => document.querySelector('form')?.requestSubmit());
    await wait();
  };
  const problem = () => document.querySelector('[role="alert"]')?.textContent;
  return { picked, onClose, options, choose, type, submit, problem };
}

describe('the snooze choices', () => {
  it('offers the named times and a custom one, and Unsnooze only on a snoozed row', async () => {
    const plain = await open();
    expect(plain.options().map((o) => o.textContent?.split(',')[0])).toEqual([
      'In 1 hour',
      'Tomorrow',
      'Next week',
      'In a month',
      'Custom date and time…',
    ]);
    await plain.choose('In 1 hour');
    // The fake clock moved on while the dialog settled.
    expect(plain.picked).toHaveLength(1);
    expect(plain.picked[0]?.getTime()).toBeGreaterThanOrEqual(snoozeUntil('hour', NOW).getTime());
    expect(plain.picked[0]?.getTime()).toBeLessThan(snoozeUntil('hour', NOW).getTime() + 1000);
    expect(plain.onClose).toHaveBeenCalled();
    unmount?.();

    const snoozed = await open(true);
    await snoozed.choose('Unsnooze');
    expect(snoozed.picked).toEqual([null]);
  });

  it('takes a date and time, and says what is wrong with a bad one', async () => {
    const menu = await open();
    await menu.choose('Custom');
    expect(menu.onClose).not.toHaveBeenCalled();
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Time');

    await menu.type('25:00');
    await menu.submit();
    expect(menu.problem()).toBe('Type a time like 09:00');
    expect(menu.picked).toEqual([]);

    await menu.type('14:30');
    await menu.submit();
    // The date starts on tomorrow.
    expect(menu.picked).toEqual([new Date(2026, 11, 31, 14, 30)]);
    expect(menu.onClose).toHaveBeenCalled();
  });
});
