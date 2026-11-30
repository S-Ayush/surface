/**
 * Which display state a user sees (SPEC-021 §3.6 item 4): their personal display for the view,
 * else the view's default (a custom view's `display`, or the tab's `ViewDefault`), else
 * `DEFAULT_VIEW_STATE`. The one that wins is read with `readViewState`, so a broken value degrades
 * field by field to the built-in default, never to the next source.
 */
import { readViewState, type ViewState } from './view-state.js';

const isPresent = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A fresh state each call, so a caller that edits it never edits a stored value. */
export function resolveDisplay(preference: unknown, viewDefault: unknown): ViewState {
  if (isPresent(preference)) return readViewState(preference);
  if (isPresent(viewDefault)) return readViewState(viewDefault);
  return readViewState(undefined);
}
