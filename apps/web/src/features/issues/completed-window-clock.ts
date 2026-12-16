// The clock of a view's completed window (SPEC-020 §3.7, E19): an issue leaves "Completed in the
// past week" without a delta, so the time is read again every minute while such a view is open.
import { useEffect, useState } from 'react';

export function useCompletedWindowClock(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const tick = () => {
      setNow(Date.now());
    };
    // Once right away too: the view may have been switched to a window long after mounting.
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 60_000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [active]);
  return now;
}
