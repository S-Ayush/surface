/**
 * What a preference target names, from the references the executor resolved (SPEC-021 §6): the
 * key of the row, what the target guard locks, and the error of an unknown target. The executor
 * already answered a target the actor can't see with `NOT_FOUND`; `notFound` is the same error
 * for one that vanishes or hides between resolving and locking, so `set` and `reset` and every
 * path answer an unknown, deleted or hidden target alike (SPEC-021 §5.3 item 4).
 */
import type { ResolvedRefs } from '@surface/domain';
import type { PreferenceKey } from '@surface/domain/model';
import type { ParsedInputOf } from '@surface/operations';
import type { viewPreferenceSet } from '@surface/operations';
import { refNotFound } from '../../executor/refs/sources.js';
import { resolved } from '../teams/shared.js';
import type { LockTarget } from '../personal/lock-target.js';

type Target = ParsedInputOf<typeof viewPreferenceSet>['target'];

export interface ResolvedTarget {
  readonly key: PreferenceKey;
  readonly lock: LockTarget;
  readonly notFound: () => Error;
}

export function resolveTarget(refs: ResolvedRefs, target: Target): ResolvedTarget {
  if (target.team !== undefined && target.tab !== undefined) {
    const team = resolved(refs['target.team'], 'target.team');
    return {
      key: { target: 'team', teamId: team.id, tab: target.tab },
      lock: { kind: 'team', id: team.id },
      notFound: () => refNotFound('TeamRef', target.team ?? '', ['target', 'team']),
    };
  }
  if (target.view !== undefined) {
    const view = resolved(refs['target.view'], 'target.view');
    return {
      key: { target: 'view', viewId: view.id },
      lock: { kind: 'view', id: view.id },
      notFound: () => refNotFound('ViewRef', target.view ?? '', ['target', 'view']),
    };
  }
  if (target.label !== undefined) {
    const label = resolved(refs['target.label'], 'target.label');
    return {
      key: { target: 'label', labelId: label.id },
      lock: { kind: 'label', id: label.id },
      notFound: () => refNotFound('LabelRef', target.label ?? '', ['target', 'label']),
    };
  }
  if (target.myIssues !== undefined) {
    return {
      key: { target: 'myIssues', tab: target.myIssues },
      lock: { kind: 'myIssues' },
      notFound: () => new Error('A My issues target is never unknown'),
    };
  }
  // The input schema names exactly one target, so this is a bug in the definition.
  throw new Error('A preference target named nothing');
}
