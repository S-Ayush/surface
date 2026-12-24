// "Move to team" on the issue page (SPEC-031 §3): pick a team, read what the move drops, confirm.
import { issueMoveTeam, issueMoveTeamPreview, type OutputOf } from '@surface/operations';
import { Button, Dialog, toast } from '@surface/ui';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useApp } from '../../app/context.js';
import { csrfFetch } from '../../app/http.js';
import { postOperation } from '../files/operation.js';
import { submitMutation, toastIfFailed } from '../teams/submit.js';
import type { Option } from './planning-data.js';
import { planningRequests } from './planning-request.js';
import styles from './planning.module.css';

type Preview = OutputOf<typeof issueMoveTeamPreview>;

function changes(preview: Preview, team: string): string[] {
  const lines: string[] = [];
  if (preview.becomesPublic)
    lines.push(
      `Everyone who can see ${team} will be able to read this issue, its comments and its files.`,
    );
  lines.push(`Status becomes ${preview.status}`);
  if (preview.droppedLabels.length > 0)
    lines.push(`Labels removed: ${preview.droppedLabels.join(', ')}`);
  if (preview.clearsEstimate) lines.push('Estimate removed');
  if (preview.clearsCycle) lines.push('Removed from its cycle');
  if (preview.clearsAssignee) lines.push('Assignee removed');
  if (preview.clearsProject) lines.push('Removed from its project');
  if (preview.clearsParent) lines.push('Removed from its parent issue');
  if (preview.detachedSubIssues > 0)
    lines.push(`Sub-issues detached: ${String(preview.detachedSubIssues)}`);
  if (preview.removedRelations > 0)
    lines.push(`Relations removed: ${String(preview.removedRelations)}`);
  return lines;
}

export function MoveToTeam({ issueId, teams }: { issueId: string; teams: readonly Option[] }) {
  const app = useApp();
  const [review, setReview] = useState<{ team: Option; preview: Preview } | null>(null);
  const open = async (id: string) => {
    const team = teams.find((t) => t.id === id);
    if (team === undefined) return;
    if (app.store?.connection !== 'online') {
      toast({ tone: 'danger', message: 'Connect to move issues' });
      return;
    }
    const send = csrfFetch(
      (url, init) => window.fetch(url, init),
      () => document.cookie,
    );
    const answer = await postOperation(send, issueMoveTeamPreview, { issue: issueId, team: id });
    if (answer.ok) setReview({ team, preview: answer.result });
    else toast({ tone: 'danger', message: answer.message });
  };
  // `Mod+Shift+M` and "Move to team…" pick the team in the menu, then ask this page to review it.
  const request = useSyncExternalStore(
    planningRequests.subscribe,
    planningRequests.snapshot,
    planningRequests.snapshot,
  );
  useEffect(() => {
    if (request?.kind !== 'moveTeam') return;
    const taken = planningRequests.take('moveTeam', issueId);
    // A hand-over from an external store (the request): `open` sets state only after its fetch.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (taken?.kind === 'moveTeam') void open(taken.teamId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per request
  }, [request]);
  const confirm = () => {
    const store = app.store;
    if (store === null || review === null) return;
    setReview(null);
    void submitMutation(store, issueMoveTeam, {
      issue: issueId,
      team: review.team.id,
      expect: review.preview.digest,
    }).then(toastIfFailed);
  };

  if (teams.length === 0) return null;

  return (
    <>
      <label className={styles.field}>
        Move to team
        <select
          className={styles.control}
          value=""
          onChange={(event) => void open(event.target.value)}
        >
          <option value="">Choose a team</option>
          {teams.map((team) => (
            <option key={team.id} value={team.id}>
              {team.label}
            </option>
          ))}
        </select>
      </label>
      {review !== null && (
        <Dialog
          open
          onOpenChange={(next) => {
            if (!next) setReview(null);
          }}
          title={`Move to ${review.team.label}`}
        >
          <ul>
            {changes(review.preview, review.team.label).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <div className={styles.row}>
            <Button onClick={confirm}>Move issue</Button>
            <Button
              variant="ghost"
              onClick={() => {
                setReview(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </Dialog>
      )}
    </>
  );
}
