/**
 * The chips an editor has drawn, for React to fill through portals (SPEC-041 §7 "live"). Not
 * TipTap's React node view: it renders with `flushSync` in the middle of a transaction, which runs
 * the editor's pending `value` effect there and takes the change being made back out.
 */
import type { MentionRef } from '@surface/domain';

export interface DrawnChip {
  readonly key: number;
  readonly dom: HTMLElement;
  readonly mention: MentionRef;
}

export class ChipStore {
  #chips: readonly DrawnChip[] = [];
  #next = 0;
  readonly #listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  snapshot = (): readonly DrawnChip[] => this.#chips;

  /** Returns how to take it away again. */
  add(dom: HTMLElement, mention: MentionRef): () => void {
    const chip = { key: this.#next++, dom, mention };
    this.#set([...this.#chips, chip]);
    return () => {
      this.#set(this.#chips.filter((other) => other !== chip));
    };
  }

  #set(chips: readonly DrawnChip[]): void {
    this.#chips = chips;
    for (const listener of [...this.#listeners]) listener();
  }
}
