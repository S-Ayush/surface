// PLAN-021 S21 (AC-29). NOT RUN (M2 test pause).
import { describe, expect, it } from 'vitest';
import { labelPageFilter, labelPath } from '../src/features/labels/label-page-model.js';

const labels = [
  { id: 'g', isGroup: true, parentId: null },
  { id: 'b', isGroup: false, parentId: 'g' },
  { id: 'a', isGroup: false, parentId: 'g' },
  { id: 'x', isGroup: false, parentId: null },
];

describe('label pages', () => {
  it('lists the issues with the label itself', () => {
    expect(labelPageFilter({ id: 'x', isGroup: false, parentId: null }, labels)).toEqual({
      field: 'labels',
      op: 'in',
      value: ['x'],
    });
  });
  it("lists the issues with any of a group's labels", () => {
    expect(labelPageFilter({ id: 'g', isGroup: true, parentId: null }, labels)).toEqual({
      field: 'labels',
      op: 'in',
      value: ['a', 'b'],
    });
  });
  it("puts a team label under its team's address", () => {
    expect(labelPath('x', 'ENG')).toBe('/team/ENG/label/x');
    expect(labelPath('x', null)).toBe('/label/x');
  });
});
