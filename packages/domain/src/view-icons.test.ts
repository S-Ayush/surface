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
});
