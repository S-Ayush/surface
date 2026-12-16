/**
 * The display controls of the list or board page on screen, for the command menu's "Group by…" and
 * its siblings (PLAN-020 S22). A display toolbar registers while it is mounted; the last one wins.
 */
import type { DisplayControls } from './display-options-model.js';

const mounted: (() => DisplayControls)[] = [];

export function registerDisplay(read: () => DisplayControls): () => void {
  mounted.push(read);
  return () => {
    const at = mounted.lastIndexOf(read);
    if (at >= 0) mounted.splice(at, 1);
  };
}

export function activeDisplay(): DisplayControls | null {
  return mounted.at(-1)?.() ?? null;
}
