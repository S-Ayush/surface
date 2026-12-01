// Moving focus inside the filter bar (SPEC-021 §3.2 item 5, §3.9, shortcuts.md §3.4e). The bar's
// keys are commands (`filter-bar:*`), so `Mod+K`, the shortcut and any button share one handler;
// these helpers are what the handlers do. Pure DOM, no React.

/** The parts that act: every chip button and the buttons after the chips (Clear, Save). */
export const PART_SELECTOR = '[data-filter-part]';

export function barParts(bar: HTMLElement): HTMLElement[] {
  return [...bar.querySelectorAll<HTMLElement>(PART_SELECTOR)];
}

/** Whether focus is on a part of this bar. The `filter-bar` commands are available only then. */
export function focusIsInBar(bar: HTMLElement | null): boolean {
  const active = document.activeElement;
  return (
    bar !== null &&
    active instanceof HTMLElement &&
    bar.contains(active) &&
    active.matches(PART_SELECTOR)
  );
}

export type Move = 'previous' | 'next' | 'first' | 'last';

/** Moves focus to another part and returns it, or `undefined` when there is nowhere to go. */
export function moveFocus(bar: HTMLElement, move: Move): HTMLElement | undefined {
  const parts = barParts(bar);
  const current = parts.findIndex((part) => part === document.activeElement);
  if (current < 0) return undefined;
  const target =
    move === 'first'
      ? 0
      : move === 'last'
        ? parts.length - 1
        : move === 'next'
          ? Math.min(current + 1, parts.length - 1)
          : Math.max(current - 1, 0);
  const part = parts[target];
  part?.focus();
  return part;
}

/** The index of the chip a part belongs to (`data-chip-index` on the chip), or `undefined`. */
export function chipIndexOf(part: Element | null): number | undefined {
  const chip = part?.closest('[data-chip-index]');
  const value = chip?.getAttribute('data-chip-index');
  if (value === null || value === undefined) return undefined;
  const index = Number(value);
  return Number.isInteger(index) ? index : undefined;
}

/**
 * Focuses the chip's values button (its second part), or its last part when it has no such button
 * (a read-only or advanced chip). Returns whether something took focus.
 */
export function focusChip(bar: HTMLElement, index: number): boolean {
  const chip = bar.querySelector(`[data-chip-index="${String(index)}"]`);
  if (chip === null) return false;
  const parts = [...chip.querySelectorAll<HTMLElement>(PART_SELECTOR)];
  const target = parts.length >= 3 ? parts[1] : parts[0];
  target?.focus();
  return target !== undefined;
}

/**
 * Focus is not on anything the user chose: nowhere (`body`), on an element that left the page, on
 * `<main>` (the overlay layer's fallback when its return target is gone, `layer.tsx` `usableTarget`)
 * or inside an overlay that is closing. A removal that closes the chip's own menu lands here, so
 * the bar then places focus itself. A click elsewhere puts focus on a real element, which stays.
 */
export function focusIsAdrift(active: Element | null): boolean {
  return (
    active === null ||
    active === document.body ||
    !active.isConnected ||
    active.tagName === 'MAIN' ||
    active.closest('[data-state="closed"]') !== null
  );
}

/** Puts focus where `intent` says, if it is still adrift or already in the bar. */
export function placeFocus(
  bar: HTMLElement | null,
  button: HTMLElement | null,
  intent: { readonly kind: 'chip'; readonly index: number } | { readonly kind: 'button' },
): void {
  const active = document.activeElement;
  const inside = active instanceof HTMLElement && bar?.contains(active) === true;
  // Anything else is something the person chose (a click elsewhere, another dialog or menu).
  if (!focusIsAdrift(active) && !inside) return;
  const placed = intent.kind === 'chip' && bar !== null && focusChip(bar, intent.index);
  if (!placed) button?.focus();
}
