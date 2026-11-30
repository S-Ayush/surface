import {
  VIEW_COLOR_PRESETS,
  VIEW_HEX_COLOR,
  VIEW_ICON_CATEGORIES,
  isViewColorPreset,
  isViewIconName,
  type ViewIconName,
} from '@surface/domain';
import { useMemo, useState, type KeyboardEvent } from 'react';
import { cx } from '../../internal/cx.js';
import { ColorPicker } from '../ColorPicker/ColorPicker.js';
import { EmojiPicker, type PickerEmoji } from '../EmojiPicker/EmojiPicker.js';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../Tabs/Tabs.js';
import { VIEW_ICON_COMPONENTS } from './icons.js';
import { viewColorPaint } from './view-color-style.js';
import styles from './ViewIconPicker.module.css';

/** Icons per row; the arrow keys move by it. Matches `grid-template-columns` in the stylesheet. */
const COLUMNS = 8;

export type ViewIconPickerProps = {
  /** The chosen icon: a name from `VIEW_ICONS`, an emoji, or none. */
  icon: string | null;
  /** The chosen colour: a preset hue, a custom `#rrggbb`, or none. */
  color: string | null;
  onIconChange: (icon: string) => void;
  onColorChange: (color: string) => void;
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
  loadEmoji,
  onClose,
  className,
}: ViewIconPickerProps) {
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState<ViewIconName | undefined>(undefined);
  const needle = query.trim().toLowerCase().replaceAll('-', ' ');
  const sections = useMemo(
    () =>
      VIEW_ICON_CATEGORIES.map((category) => ({
        id: category.id,
        name: category.name,
        icons: category.icons.filter((name): name is ViewIconName =>
          name.replaceAll('-', ' ').includes(needle),
        ),
      })).filter((section) => section.icons.length > 0),
    [needle],
  );
  const visible = sections.flatMap((section) => section.icons);
  const current = isViewIconName(icon) ? icon : undefined;
  // One tab stop: the icon last focused, else the chosen one, else the first shown.
  const stop = [focused, current].find((name) => name !== undefined && visible.includes(name));
  const tabStop = stop ?? visible[0];
  const paint = viewColorPaint(color);

  function move(event: KeyboardEvent<HTMLDivElement>) {
    if (focused === undefined) return;
    const at = visible.indexOf(focused);
    const deltas: Readonly<Record<string, number>> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -COLUMNS,
      ArrowDown: COLUMNS,
    };
    const delta = deltas[event.key];
    let next: number | undefined;
    if (delta !== undefined) next = Math.min(visible.length - 1, Math.max(0, at + delta));
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = visible.length - 1;
    const name = next === undefined ? undefined : visible[next];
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
          custom={{
            value: color !== null && VIEW_HEX_COLOR.test(color) ? color : undefined,
            onChange: onColorChange,
          }}
        />
      </div>
    </div>
  );
}
