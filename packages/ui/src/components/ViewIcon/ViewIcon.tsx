import { isViewIconName } from '@surface/domain';
import { cx } from '../../internal/cx.js';
import { VIEW_ICON_COMPONENTS } from './icons.js';
import { viewColorPaint } from './view-color-style.js';
import styles from './ViewIcon.module.css';

export type ViewIconProps = {
  /** A name from `VIEW_ICONS`, a single emoji, or none (the default Layers icon). */
  icon: string | null | undefined;
  /** A preset hue, a custom `#rrggbb`, or none (the secondary text colour). Emoji keep their own. */
  color?: string | null;
  /** Names the icon for screen readers. Without it the icon is decorative. */
  label?: string;
  className?: string;
};

/** The icon of a custom view, in its colour (SPEC-021 §7.1, design-system §5.3). */
export function ViewIcon({ icon, color, label, className }: ViewIconProps) {
  const a11y = label === undefined ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label };
  if (icon !== null && icon !== undefined && !isViewIconName(icon)) {
    // Not a listed name, so a single emoji (the model checks it); it ignores the colour.
    return (
      <span className={cx(styles.root, styles.emoji, className)} {...a11y}>
        {icon}
      </span>
    );
  }
  const Glyph = VIEW_ICON_COMPONENTS[icon ?? 'layers'];
  const paint = viewColorPaint(color);
  return (
    <span className={cx(styles.root, paint.className, className)} style={paint.style} {...a11y}>
      <Glyph aria-hidden />
    </span>
  );
}
