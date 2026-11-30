import { VIEW_HEX_COLOR } from '@surface/domain';
import { Check, Plus } from 'lucide-react';
import { RadioGroup } from 'radix-ui';
import { useState } from 'react';
import { cx } from '../../internal/cx.js';
import { LABEL_HUES, type LabelHue } from '../../tokens.gen.js';
import { viewColorFor } from '../../view-color.js';
import { Input } from '../Input/Input.js';
import { viewColorPaint } from '../ViewIcon/view-color-style.js';
import styles from './ColorPicker.module.css';

/** Sentence-case names for the 12 palette hues, used as accessible names. */
export const HUE_NAMES: Readonly<Record<LabelHue, string>> = {
  gray: 'Gray',
  red: 'Red',
  orange: 'Orange',
  amber: 'Amber',
  yellow: 'Yellow',
  lime: 'Lime',
  green: 'Green',
  teal: 'Teal',
  cyan: 'Cyan',
  blue: 'Blue',
  violet: 'Violet',
  pink: 'Pink',
};

function isLabelHue(value: string): value is LabelHue {
  return LABEL_HUES.some((hue) => hue === value);
}

export type ColorPickerProps = {
  value: LabelHue | undefined;
  onValueChange: (hue: LabelHue) => void;
  /** Names the group, e.g. "Team color". */
  'aria-label': string;
  className?: string;
  /** Offer only these hues, in this order (a view's nine presets). Default: all twelve. */
  hues?: readonly LabelHue[];
  /**
   * Adds a "Custom" swatch with a `#rrggbb` field and a live preview in both themes. Only
   * ViewIcon's picker passes it (SPEC-021 D5, design-system §5.3): labels and teams keep the palette.
   * `value` is the custom colour in use, or undefined while a preset is chosen.
   */
  custom?: { value: string | undefined; onChange: (hex: string) => void };
};

const CUSTOM = 'custom';
export const CUSTOM_COLOR_ERROR = 'Enter a colour like #3b82f6.';

/** The 12-hue palette for labels, teams and projects (design-system §2.2, §5.3). No free hex, except `custom`. */
export function ColorPicker({
  value,
  onValueChange,
  className,
  hues = LABEL_HUES,
  custom,
  'aria-label': ariaLabel,
}: ColorPickerProps) {
  const customValue = custom?.value;
  // "Custom" was chosen and no valid colour is typed yet. An outside change of the colour (a
  // preset or another custom one) ends it, so the swatch that shows is always the colour's.
  const [pending, setPending] = useState(false);
  const [seen, setSeen] = useState({ value, customValue });
  if (seen.value !== value || seen.customValue !== customValue) {
    setSeen({ value, customValue });
    setPending(false);
  }
  const showCustom = custom !== undefined && (customValue !== undefined || pending);
  const selected = showCustom ? CUSTOM : (value ?? '');
  const customPaint = viewColorPaint(customValue);
  return (
    <div className={cx(styles.wrap, className)}>
      <RadioGroup.Root
        className={styles.root}
        value={selected}
        onValueChange={(next) => {
          if (next === CUSTOM && custom !== undefined) {
            setPending(true);
          } else if (isLabelHue(next)) {
            setPending(false);
            onValueChange(next);
          }
        }}
        loop
        aria-label={ariaLabel}
      >
        {hues.map((hue) => (
          <RadioGroup.Item
            key={hue}
            value={hue}
            className={styles.swatch}
            style={{ backgroundColor: `var(--label-${hue})` }}
            aria-label={HUE_NAMES[hue]}
          >
            <RadioGroup.Indicator className={styles.indicator}>
              <Check aria-hidden />
            </RadioGroup.Indicator>
          </RadioGroup.Item>
        ))}
        {custom !== undefined && (
          <RadioGroup.Item
            value={CUSTOM}
            className={cx(styles.swatch, styles.customSwatch, customPaint.className)}
            style={customPaint.style}
            data-set={customValue !== undefined || undefined}
            aria-label="Custom color"
          >
            <RadioGroup.Indicator className={styles.indicator}>
              <Check aria-hidden />
            </RadioGroup.Indicator>
            {!showCustom && <Plus aria-hidden className={styles.plus} />}
          </RadioGroup.Item>
        )}
      </RadioGroup.Root>
      {custom !== undefined && showCustom && (
        <CustomColor value={customValue} onChange={custom.onChange} />
      )}
    </div>
  );
}

const PREVIEW_THEMES = ['light', 'dark'] as const;

/** The `#rrggbb` field with the colour as it will show on each theme's panel. */
function CustomColor({
  value,
  onChange,
}: {
  value: string | undefined;
  onChange: (hex: string) => void;
}) {
  const [draft, setDraft] = useState(value ?? '');
  const [typing, setTyping] = useState(false);
  // An outside change of the colour fills the field, unless someone is typing in it, and never
  // when it is what they just typed (the host may store it in another case).
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    if (!typing && value !== undefined && value.toLowerCase() !== draft.toLowerCase()) {
      setDraft(value);
    }
  }
  const valid = VIEW_HEX_COLOR.test(draft);
  const invalid = draft !== '' && !valid;
  return (
    <div className={styles.custom}>
      <Input
        label="Custom colour"
        size="sm"
        placeholder="#3b82f6"
        spellCheck={false}
        autoComplete="off"
        value={draft}
        onFocus={() => setTyping(true)}
        onBlur={() => setTyping(false)}
        error={invalid ? CUSTOM_COLOR_ERROR : undefined}
        onChange={(event) => {
          const next = event.target.value.trim();
          setDraft(next);
          if (VIEW_HEX_COLOR.test(next)) onChange(next);
        }}
      />
      <div className={styles.previews} aria-hidden="true">
        {PREVIEW_THEMES.map((theme) => (
          <div key={theme} data-theme={theme} className={styles.preview}>
            <span
              className={styles.previewDot}
              style={{ backgroundColor: valid ? viewColorFor(draft, theme) : 'transparent' }}
            />
            {theme === 'light' ? 'Light' : 'Dark'}
          </div>
        ))}
      </div>
    </div>
  );
}
