import { isSingleEmoji } from './emoji.js';

/**
 * The icons a custom view can wear (SPEC-021 §3.1 `icon`, D5): Lucide names, kebab-case, in the
 * categories the picker's grid shows. The domain keeps only the names (no UI dependency); `packages/ui`
 * maps each to its component and its test fails when one is missing.
 */
export const VIEW_ICON_CATEGORIES = [
  {
    id: 'views',
    name: 'Views',
    icons: [
      'layers',
      'layout-list',
      'list-checks',
      'list-filter',
      'funnel',
      'inbox',
      'folder',
      'folder-open',
      'archive',
      'bookmark',
      'eye',
      'search',
    ],
  },
  {
    id: 'work',
    name: 'Work',
    icons: [
      'target',
      'crosshair',
      'flag',
      'rocket',
      'zap',
      'flame',
      'lightbulb',
      'bug',
      'wrench',
      'hammer',
      'puzzle',
      'package',
      'box',
      'boxes',
      'clipboard-list',
      'file-text',
    ],
  },
  {
    id: 'tech',
    name: 'Tech',
    icons: [
      'code',
      'terminal',
      'cpu',
      'database',
      'server',
      'cloud',
      'globe',
      'shield',
      'lock',
      'key',
      'settings',
      'sliders-horizontal',
    ],
  },
  {
    id: 'time',
    name: 'Time and progress',
    icons: [
      'calendar',
      'clock',
      'timer',
      'hourglass',
      'chart-bar',
      'chart-line',
      'chart-pie',
      'trending-up',
      'activity',
      'gauge',
      'circle-check',
      'circle-dot',
      'circle-alert',
      'triangle-alert',
      'circle-help',
    ],
  },
  {
    id: 'people',
    name: 'People and talk',
    icons: [
      'user',
      'users',
      'user-check',
      'smile',
      'heart',
      'star',
      'message-square',
      'mail',
      'phone',
      'megaphone',
      'bell',
      'book-open',
      'tag',
      'hash',
      'at-sign',
    ],
  },
  {
    id: 'things',
    name: 'Things',
    icons: [
      'sparkles',
      'palette',
      'pen',
      'brush',
      'image',
      'camera',
      'music',
      'gamepad-2',
      'trophy',
      'medal',
      'award',
      'gift',
      'coffee',
      'leaf',
      'sun',
      'moon',
      'snowflake',
      'umbrella',
      'house',
      'building-2',
      'briefcase',
      'shopping-cart',
      'credit-card',
      'dollar-sign',
      'wallet',
      'truck',
      'plane',
      'car',
      'anchor',
      'life-buoy',
      'map-pin',
      'compass',
    ],
  },
] as const;

type Category = (typeof VIEW_ICON_CATEGORIES)[number];

export type ViewIconName = Category['icons'][number];

/** Every view icon name, in the picker's order. */
export const VIEW_ICONS: readonly ViewIconName[] = VIEW_ICON_CATEGORIES.flatMap(
  (category): readonly ViewIconName[] => category.icons,
);

export function isViewIconName(value: unknown): value is ViewIconName {
  return typeof value === 'string' && VIEW_ICONS.some((name) => name === value);
}

/** A view's `icon`: a name from `VIEW_ICONS` or a single emoji (the check both sides run). */
export function isViewIcon(value: unknown): value is string {
  return typeof value === 'string' && (isViewIconName(value) || isSingleEmoji(value));
}

/**
 * The nine preset swatches: nine of design-system §2.2's twelve hues, stored by name and drawn
 * with the palette's tuned values (SPEC-021 §3.1 `color`, §7.1).
 */
export const VIEW_COLOR_PRESETS = [
  'gray',
  'red',
  'orange',
  'yellow',
  'green',
  'teal',
  'blue',
  'violet',
  'pink',
] as const;

export type ViewColorPreset = (typeof VIEW_COLOR_PRESETS)[number];

/** A custom colour: `#rrggbb`, lower or upper case (stored as typed, SPEC-021 §7.1). */
export const VIEW_HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export function isViewColorPreset(value: unknown): value is ViewColorPreset {
  return typeof value === 'string' && VIEW_COLOR_PRESETS.some((hue) => hue === value);
}

/** A view's `color`: a preset hue name or a custom `#rrggbb`. */
export function isViewColor(value: unknown): value is string {
  return isViewColorPreset(value) || (typeof value === 'string' && VIEW_HEX_COLOR.test(value));
}
