import { isSingleEmoji, isViewIconName } from '@surface/domain';
import { cx } from '../../internal/cx.js';
import { VIEW_ICON_COMPONENTS } from './icons.js';
import { viewColorPaint } from './view-color-style.js';
import styles from './ViewIcon.module.css';

export type ViewIconProps = {
  /** A name from `VIEW_ICONS`, a single emoji, or none. Anything else shows the default icon. */
  icon: string | null | undefined;
  /** A preset hue, a custom `#rrggbb`, or none (the secondary text colour). Emoji keep their own. */
  color?: string | null;
  /** Names the icon for screen readers. Without it the icon is decorative. */
  label?: string;
  className?: string;
};

/**
 * The icon of a custom view, in its colour (SPEC-021 §7.1, design-system §5.3). A view with no
 * icon, or one this build does not know (a name from a newer version, text that is not one emoji),
 * shows Layers: the page never prints a stored string it cannot vouch for. Layers is a plan choice,
 * as the spec names no default.
 */
export function ViewIcon({ icon, color, label, className }: ViewIconProps) {
  const a11y = label === undefined ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label };
  if (icon !== null && icon !== undefined && !isViewIconName(icon) && isSingleEmoji(icon)) {
    // One emoji: it keeps its own colours and ignores `color`.
    return (
      <span className={cx(styles.root, styles.emoji, className)} {...a11y}>
        {icon}
      </span>
    );
  }
  const Glyph = isViewIconName(icon) ? VIEW_ICON_COMPONENTS[icon] : VIEW_ICON_COMPONENTS.layers;
  const paint = viewColorPaint(color);
  return (
    <span className={cx(styles.root, paint.className, className)} style={paint.style} {...a11y}>
      <Glyph aria-hidden />
    </span>
  );
}
