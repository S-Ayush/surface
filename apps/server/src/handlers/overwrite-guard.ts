// SPEC-041 §4.5: a signed-in app that can't show a stored document must not write over it.
import { docVersionNeeded, OUTDATED_TEXT_MESSAGE, type Actor } from '@surface/domain';
import { SurfaceError } from '../executor/errors.js';

/** Throws when writing over `stored` would drop something the writer never saw. */
export type OverwriteGuard = (stored: unknown) => void;

/**
 * For the request in hand. Only sessions: API keys and MCP write Markdown from what they were
 * given, and have no schema of their own. A missing version is an app from before versions were
 * sent.
 */
export function overwriteGuard(writer: {
  readonly actor: Pick<Actor, 'kind'>;
  readonly clientDocVersion?: number | undefined;
}): OverwriteGuard {
  const { actor, clientDocVersion = 1 } = writer;
  return (stored) => {
    if (actor.kind !== 'user' || docVersionNeeded(stored) <= clientDocVersion) return;
    throw new SurfaceError('CONFLICT', OUTDATED_TEXT_MESSAGE);
  };
}
