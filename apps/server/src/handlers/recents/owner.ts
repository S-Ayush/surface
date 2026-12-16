import type { Actor } from '@surface/domain';
import { SurfaceError } from '../../executor/errors.js';

/** The owner: the user the actor acts for. Only the system actor has none. */
export function recentOwner(actor: Actor): string {
  if (actor.userId === undefined) {
    throw new SurfaceError('FORBIDDEN', 'Recents belong to a user. The system actor has none.');
  }
  return actor.userId;
}
