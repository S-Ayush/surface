// Scrolls an embedded issue page to one comment (SPEC-040 §7). The comments arrive after the page,
// so it watches for the card for a few seconds. It moves the view only, never focus.
import { useEffect } from 'react';

const GIVE_UP_AFTER_MS = 5000;

export function ScrollToComment({ commentId }: { commentId: string }) {
  useEffect(() => {
    const show = () => {
      const card = document.getElementById(`comment-${commentId}`);
      card?.scrollIntoView({ block: 'center' });
      return card !== null;
    };
    if (show()) return;
    const observer = new MutationObserver(() => {
      if (show()) stop();
    });
    const timer = window.setTimeout(() => stop(), GIVE_UP_AFTER_MS);
    const stop = () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
    observer.observe(document.body, { childList: true, subtree: true });
    return stop;
  }, [commentId]);
  return null;
}
