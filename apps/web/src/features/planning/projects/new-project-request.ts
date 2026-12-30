// "Create project…" in Mod+K opens the dialog of the projects page that is open. Elsewhere the
// command goes to the projects page, and the request is held until that page takes it.
let pending = false;
const listeners = new Set<() => void>();

/** True when an open projects page took it; false when the caller has to go there. */
export function requestNewProject(): boolean {
  pending = true;
  const taken = listeners.size > 0;
  for (const listener of listeners) listener();
  return taken;
}

/** Calls `open` for a waiting request and for every later one. */
export function onNewProjectRequest(open: () => void): () => void {
  const take = () => {
    if (!pending) return;
    pending = false;
    open();
  };
  listeners.add(take);
  take();
  return () => {
    listeners.delete(take);
  };
}
