import {
  VIEW_COLOR_PRESETS,
  VIEW_HEX_COLOR,
  isViewColorPreset,
  isViewIconName,
  type ViewIconName,
} from '@surface/domain';
import { useMemo, useState, type KeyboardEvent } from 'react';
import { cx } from '../../internal/cx.js';
import { ColorPicker } from '../ColorPicker/ColorPicker.js';
import { EmojiPicker, type PickerEmoji } from '../EmojiPicker/EmojiPicker.js';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../Tabs/Tabs.js';
import { iconAt, iconCellOf, iconSections, moveIconCell } from './icon-grid.js';
import { VIEW_ICON_COMPONENTS } from './icons.js';
import { viewColorPaint } from './view-color-style.js';
import styles from './ViewIconPicker.module.css';

export type ViewIconPickerProps = {
  /** The chosen icon: a name from `VIEW_ICONS`, an emoji, or none. */
  icon: string | null;
  /** The chosen colour: a preset hue, a custom `#rrggbb`, or none. */
  color: string | null;
  onIconChange: (icon: string) => void;
  onColorChange: (color: string) => void;
  /** False leaves only the preset swatches (a project's colour is one of the palette). */
  customColor?: boolean;
  /** The bundled emoji data (`loadEmoji` from `@surface/editor`); the picker makes no request. */
  loadEmoji: () => Promise<readonly PickerEmoji[]>;
  /** Called after an emoji is picked and on `Esc` in the emoji search. */
  onClose?: () => void;
  className?: string;
};

/** "chart-bar" -> "Chart bar": the accessible name of an icon. */
function iconLabel(name: string): string {
  const spaced = name.replaceAll('-', ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * Choose a view's icon and colour (SPEC-021 D5, design-system §5.3): Icons and Emojis tabs, a
 * search field, a categorised grid, nine swatches and a custom colour. The host puts it in a Popover.
 */
export function ViewIconPicker({
  icon,
  color,
  onIconChange,
  onColorChange,
  customColor = true,
  loadEmoji,
  onClose,
  className,
}: ViewIconPickerProps) {
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState<ViewIconName | undefined>(undefined);
  const sections = useMemo(() => iconSections(query), [query]);
  const visible = sections.flatMap((section) => section.icons);
  const current = isViewIconName(icon) ? icon : undefined;
  // One tab stop: the icon last focused, else the chosen one, else the first shown.
  const stop = [focused, current].find((name) => name !== undefined && visible.includes(name));
  const tabStop = stop ?? visible[0];
  const paint = viewColorPaint(color);

  function move(event: KeyboardEvent<HTMLDivElement>) {
    // Alt+Left (back), Cmd+Up and the like belong to the browser.
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const key = event.key;
    if (
      key !== 'ArrowLeft' &&
      key !== 'ArrowRight' &&
      key !== 'ArrowUp' &&
      key !== 'ArrowDown' &&
      key !== 'Home' &&
      key !== 'End'
    ) {
      return;
    }
    const from = focused === undefined ? null : iconCellOf(sections, focused);
    if (from === null) return;
    const name = iconAt(sections, moveIconCell(sections, from, key));
    if (name === undefined) return;
    event.preventDefault();
    setFocused(name);
    event.currentTarget.querySelector<HTMLElement>(`[data-icon="${name}"]`)?.focus();
  }

  return (
    <div className={cx(styles.root, className)}>
      <Tabs defaultValue="icons">
        <TabsList aria-label="Icon type">
          <TabsTrigger value="icons">Icons</TabsTrigger>
          <TabsTrigger value="emojis">Emojis</TabsTrigger>
        </TabsList>
        <TabsContent value="icons" className={styles.panel}>
          <input
            className={styles.search}
            aria-label="Search icons"
            placeholder="Search icons…"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {sections.length === 0 ? (
            <div role="status" className={styles.message}>
              No icons match “{query.trim()}”
            </div>
          ) : (
            // The arrow keys bubble up from the icon buttons, which are the focusable parts.
            <div className={styles.list} onKeyDown={move}>
              {sections.map((section) => (
                <div key={section.id} role="group" aria-label={section.name}>
                  <div className={styles.heading} aria-hidden="true">
                    {section.name}
                  </div>
                  <div className={styles.grid}>
                    {section.icons.map((name) => {
                      const Glyph = VIEW_ICON_COMPONENTS[name];
                      const chosen = name === current;
                      return (
                        <button
                          key={name}
                          type="button"
                          data-icon={name}
                          className={cx(styles.cell, chosen && paint.className)}
                          style={chosen ? paint.style : undefined}
                          aria-label={iconLabel(name)}
                          aria-pressed={chosen}
                          tabIndex={name === tabStop ? 0 : -1}
                          onFocus={() => setFocused(name)}
                          onClick={() => onIconChange(name)}
                        >
                          <Glyph aria-hidden />
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </TabsContent>
        <TabsContent value="emojis" className={styles.panel}>
          <EmojiPicker
            className={styles.emoji}
            label="Search emoji"
            loadEmoji={loadEmoji}
            onSelect={onIconChange}
            onClose={onClose}
          />
        </TabsContent>
      </Tabs>
      <div className={styles.colors}>
        <ColorPicker
          aria-label="View color"
          hues={VIEW_COLOR_PRESETS}
          value={color !== null && isViewColorPreset(color) ? color : undefined}
          onValueChange={onColorChange}
          {...(customColor
            ? {
                custom: {
                  value: color !== null && VIEW_HEX_COLOR.test(color) ? color : undefined,
                  onChange: onColorChange,
                },
              }
            : {})}
        />
      </div>
    </div>
  );
}
