// SPEC-021 AC-36: a view's icon is a listed Lucide name or one emoji; its colour a preset or #rrggbb.
import { describe, expect, it } from 'vitest';
import { COLOR_HUES } from './index.js';
import {
  VIEW_COLOR_PRESETS,
  VIEW_ICONS,
  isViewColor,
  isViewIcon,
  isViewIconName,
} from './view-icons.js';

describe('VIEW_ICONS', () => {
  it('lists each name once, in kebab-case', () => {
    expect(new Set(VIEW_ICONS).size).toBe(VIEW_ICONS.length);
    for (const name of VIEW_ICONS) expect(name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  it('accepts a listed name or one emoji, and nothing else', () => {
    expect(isViewIcon('rocket')).toBe(true);
    expect(isViewIcon('🚀')).toBe(true);
    expect(isViewIcon('👨‍👩‍👧')).toBe(true);
    expect(isViewIcon('🚀🚀')).toBe(false);
    expect(isViewIcon('not-an-icon')).toBe(false);
    expect(isViewIcon('')).toBe(false);
    expect(isViewIcon(3)).toBe(false);
    expect(isViewIconName('🚀')).toBe(false);
  });
});

describe('isViewIcon on awkward input', () => {
  it.each(['🇫🇷', '👍🏽', '1️⃣', '👨‍👩‍👧'])('accepts the one emoji %s', (value) => {
    expect(isViewIcon(value)).toBe(true);
  });

  it.each([
    '1',
    '7',
    '__proto__',
    'constructor',
    'toString',
    ' rocket',
    'rocket ',
    'Rocket',
    'rocket\n',
    '🚀\n',
    '🚀 ',
    '🇫',
    '👍👍',
    '',
  ])('refuses %j', (value) => {
    expect(isViewIcon(value)).toBe(false);
  });

  it('refuses what is not a string', () => {
    for (const value of [null, undefined, 0, {}, ['rocket']]) expect(isViewIcon(value)).toBe(false);
  });
});

describe('view colour', () => {
  it('has nine presets, all palette hues', () => {
    expect(VIEW_COLOR_PRESETS).toHaveLength(9);
    for (const hue of VIEW_COLOR_PRESETS) expect(COLOR_HUES).toContain(hue);
  });

  it('accepts a preset or #rrggbb only', () => {
    expect(isViewColor('teal')).toBe(true);
    expect(isViewColor('#3b82f6')).toBe(true);
    expect(isViewColor('#3B82F6')).toBe(true);
    expect(isViewColor('#fff')).toBe(false);
    expect(isViewColor('3b82f6')).toBe(false);
    expect(isViewColor('#3b82f6ff')).toBe(false);
    expect(isViewColor('amber')).toBe(false);
    expect(isViewColor(null)).toBe(false);
  });

  it.each([
    'Red',
    'TEAL',
    '__proto__',
    'constructor',
    ' #3b82f6',
    '#3b82f6 ',
    '# 3b82f6',
    '#3b82f6\n',
    '\n#3b82f6',
    '#٣٣٣٣٣٣',
    '#３ｂ８２ｆ６',
    '#3b82g6',
    '#3b82f',
    '',
  ])('refuses %j', (value) => {
    expect(isViewColor(value)).toBe(false);
  });
});
