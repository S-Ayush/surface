/**
 * @vitest-environment jsdom
 */
// The id normaliser of the private-team leak tests (members-private-team.test.tsx): it equalises
// React's generated ids and nothing else, so the comparison still sees any other difference.
import { describe, expect, it } from 'vitest';
import { markupWithStableIds } from './stable-ids.js';

const html = (inner: string, reserved: readonly string[] = []) => {
  const root = document.createElement('div');
  root.innerHTML = inner;
  return markupWithStableIds(root, reserved);
};
const field = (id: string, text = 'Filter members', label = 'Search') =>
  `<label for="${id}">${text}</label><input id="${id}" aria-label="${label}">`;

describe('markupWithStableIds', () => {
  it('makes two pages equal that differ only in generated ids, with letters in the counter', () => {
    expect(html(field('_r_1q0_'))).toBe(html(field('_r_1q1_')));
    expect(html(field('_r_a_'))).toBe(html(field('_r_v0_')));
  });

  it('keeps a label tied to its own input', () => {
    expect(html(field('_r_1q0_'))).toBe(
      '<label for="[id-1]">Filter members</label><input id="[id-1]" aria-label="Search">',
    );
  });

  it('notices one extra character of private text', () => {
    expect(html(field('_r_1_'))).not.toBe(html(field('_r_2_', 'Filter members!')));
  });

  it('notices a different aria-label', () => {
    expect(html(field('_r_1_'))).not.toBe(html(field('_r_2_', 'Filter members', 'Search SECRET')));
  });

  it('notices a different number of rows', () => {
    const row = '<div role="row">Ada</div>';
    expect(html(`${row}${field('_r_1_')}`)).not.toBe(html(`${row}${row}${field('_r_2_')}`));
  });

  it('notices an id that points at the wrong element', () => {
    const right = '<label for="_r_1_">A</label><input id="_r_1_"><input id="_r_2_">';
    const wrong = '<label for="_r_2_">A</label><input id="_r_1_"><input id="_r_2_">';
    expect(html(right)).not.toBe(html(wrong));
  });

  it('notices a missing, a repeated and a swapped id', () => {
    const base = '<input id="_r_1_"><input id="_r_2_"><span aria-describedby="_r_1_"></span>';
    const missing = '<input><input id="_r_2_"><span aria-describedby="_r_1_"></span>';
    const repeated = '<input id="_r_1_"><input id="_r_1_"><span aria-describedby="_r_1_"></span>';
    const swapped = '<input id="_r_1_"><input id="_r_2_"><span aria-describedby="_r_2_"></span>';
    const renumbered = '<input id="_r_5_"><input id="_r_6_"><span aria-describedby="_r_5_"></span>';
    expect(html(base)).not.toBe(html(missing));
    expect(html(base)).not.toBe(html(repeated));
    expect(html(base)).not.toBe(html(swapped));
    expect(html(base)).toBe(html(renumbered));
  });

  it('notices an extra generated id', () => {
    expect(html('<input id="_r_1_">')).not.toBe(html('<input id="_r_1_"><i id="_r_2_"></i>'));
  });

  it('replaces each id inside a list of ids, and only in id attributes', () => {
    expect(html('<p aria-labelledby="_r_1_ _r_2_"></p><i id="_r_1_"></i>')).toBe(
      '<p aria-labelledby="[id-1] [id-2]"></p><i id="[id-1]"></i>',
    );
    // Text, class, aria-label and data attributes are never rewritten.
    const kept = '<p class="_r_1_" aria-label="_r_2_" data-x="_r_3_">_r_4_</p>';
    expect(html(kept)).toBe(kept);
  });

  it('does not replace an id that holds a team name, a key or a UUID', () => {
    const uuid = '123e4567-e89b-12d3-a456-426614174000';
    expect(html('<i id="_r_secret_"></i>', ['SECRET'])).toBe('<i id="_r_secret_"></i>');
    expect(html('<i id="_r_eng_"></i>', ['ENG'])).not.toBe(html('<i id="_r_1_"></i>', ['ENG']));
    expect(html('<i id="_r_secret_"></i>', ['SECRET'])).not.toBe(
      html('<i id="_r_1_"></i>', ['SECRET']),
    );
    expect(html(`<i id="${uuid}"></i><i id="team-secret"></i>`)).toBe(
      `<i id="${uuid}"></i><i id="team-secret"></i>`,
    );
  });

  it('refuses a page that already holds a placeholder', () => {
    expect(() => html('<i id="[id-1]"></i>')).toThrow('placeholder');
  });

  it('leaves ids that React did not generate alone', () => {
    const own = '<i id="setting-member-u1"></i><i id="_R_1_"></i><i id="_r_01_"></i>';
    expect(html(own)).toBe(own);
  });
});
