// "Create project…" in Mod+K opens the projects page with the dialog open. The command runs
// before the page mounts, so the ask is held until the page takes it.
let pending = false;
const listeners = new Set<() => void>();

export function requestNewProject(): void {
  pending = true;
  for (const listener of listeners) listener();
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
