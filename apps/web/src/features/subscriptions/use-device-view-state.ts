// A display kept on this device only: the Subscribed tab has no synced preference, as
// `viewPreference.set` names Assigned and Created alone.
import { readViewState, type ViewState } from '@surface/domain';
import { useCallback, useState } from 'react';

const key = (name: string) => `surface.display.${name}`;

function read(name: string): ViewState | undefined {
  try {
    const stored = window.localStorage.getItem(key(name));
    return stored === null ? undefined : readViewState(JSON.parse(stored));
  } catch {
    return undefined;
  }
}

export function useDeviceViewState(name: string) {
  const [state, setState] = useState(() => read(name));
  const change = useCallback(
    (next: ViewState) => {
      setState(next);
      try {
        window.localStorage.setItem(key(name), JSON.stringify(next));
      } catch {
        // Kept for as long as the page lasts.
      }
    },
    [name],
  );
  const reset = useCallback(() => {
    setState(undefined);
    try {
      window.localStorage.removeItem(key(name));
    } catch {
      // As above.
    }
  }, [name]);
  return { state, change, reset };
}
