import { isViewColorPreset } from '@surface/domain';
import type { CSSProperties } from 'react';
import { viewColorFor, isHexColor } from '../../view-color.js';
import styles from './ViewIcon.module.css';

/**
 * How to paint something in a view colour: a preset uses the palette's own token, a custom
 * `#rrggbb` carries both themes' values and the stylesheet picks one (SPEC-021 §7.1), so the
 * colour follows the theme with no JavaScript. No colour: the current text colour.
 */
export function viewColorPaint(color: string | null | undefined): {
  className: string | undefined;
  style: CSSProperties | undefined;
} {
  if (color === null || color === undefined) return { className: undefined, style: undefined };
  if (isViewColorPreset(color)) {
    return { className: undefined, style: { color: `var(--label-${color})` } };
  }
  if (isHexColor(color)) {
    const vars: Record<string, string> = {
      '--view-color-light': viewColorFor(color, 'light'),
      '--view-color-dark': viewColorFor(color, 'dark'),
    };
    return { className: styles.custom, style: vars };
  }
  return { className: undefined, style: undefined };
}
