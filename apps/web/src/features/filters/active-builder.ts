/**
 * The Advanced filter builder on screen, for its Mod+K commands (SPEC-021 §3.11 item 7). The
 * builder registers while it is open. "Add", and "Switch to", act on the group holding the row
 * that last had focus.
 */
export interface BuilderActions {
  /** What "Switch to …" names: the other logic of the group the commands act on. */
  readonly other: 'All of' | 'Any of';
  /** Undefined when the group is at a limit (§3.11 item 6). */
  readonly addCondition: (() => void) | undefined;
  readonly addGroup: (() => void) | undefined;
  readonly switchLogic: () => void;
  readonly apply: () => void;
}

const mounted: (() => BuilderActions)[] = [];

export function registerBuilder(read: () => BuilderActions): () => void {
  mounted.push(read);
  return () => {
    const at = mounted.lastIndexOf(read);
    if (at >= 0) mounted.splice(at, 1);
  };
}

export function activeBuilder(): BuilderActions | null {
  return mounted.at(-1)?.() ?? null;
}
