// "Remove member…" from the command menu or a context menu asks first (SPEC-022 §3.11): the choice
// leaves a request here and `TeamsHost` shows the dialog. Ids only; names are read from the replica.

export interface RemoveRequest {
  readonly teamId: string;
  readonly userId: string;
}

let current: RemoveRequest | undefined;
const listeners = new Set<() => void>();

export const removeRequests = {
  ask: (request: RemoveRequest | undefined): void => {
    current = request;
    for (const listener of listeners) listener();
  },
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  snapshot: (): RemoveRequest | undefined => current,
};
