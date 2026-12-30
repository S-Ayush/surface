// "New project" (SPEC-033 §3): name is the only required field; the lead team defaults to the
// page's team.
import { uuidv7, type ProjectStatus } from '@surface/domain';
import { Team, User } from '@surface/domain/model';
import { projectCreate } from '@surface/operations';
import { Button, Dialog, DialogClose } from '@surface/ui';
import { useNavigate } from '@tanstack/react-router';
import { useCallback, useState, type FormEvent } from 'react';
import { useApp, useObserved } from '../../../app/context.js';
import { submitMutation, toastIfFailed } from '../../teams/submit.js';
import { DatePill, LeadPill, LeadTeamPill, PriorityPill, StatusPill } from './pills.js';
import styles from './projects.module.css';

export function NewProjectDialog({
  teamId,
  onClose,
}: {
  /** The lead team to start with: the team page's, or the user's first. */
  teamId: string | null;
  onClose: () => void;
}) {
  const app = useApp();
  const navigate = useNavigate();
  const usersText = useObserved(
    useCallback(
      () =>
        JSON.stringify(
          (app.readyStore?.pool.all(User) ?? [])
            .filter((u) => u.active)
            .map((u) => ({ id: u.id, name: u.name }))
            .sort((a, b) => a.name.localeCompare(b.name)),
        ),
      [app],
    ),
  );
  const users = JSON.parse(usersText) as { id: string; name: string }[];
  const teams = app.teams().map((t) => ({ id: t.id, name: t.name }));
  // A team page's team leads even when the user isn't in it, and the pill has to name it.
  const pageTeam = teamId === null ? undefined : app.readyStore?.pool.get(Team, teamId);
  if (pageTeam !== undefined && !teams.some((t) => t.id === pageTeam.id)) {
    teams.unshift({ id: pageTeam.id, name: pageTeam.name });
  }
  const [name, setName] = useState('');
  const [summary, setSummary] = useState('');
  const [status, setStatus] = useState<ProjectStatus>('backlog');
  const [priority, setPriority] = useState(0);
  const [lead, setLead] = useState<string | null>(null);
  const [leadTeam, setLeadTeam] = useState(teamId ?? teams[0]?.id ?? '');
  const [startDate, setStartDate] = useState<string | null>(null);
  const [targetDate, setTargetDate] = useState<string | null>(null);
  const invalidDates = startDate !== null && targetDate !== null && startDate > targetDate;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const store = app.store;
    const value = name.trim();
    if (store === null || value === '' || leadTeam === '' || invalidDates) return;
    const id = uuidv7();
    onClose();
    void submitMutation(store, projectCreate, {
      id,
      name: value,
      team: leadTeam,
      summary: summary.trim(),
      status,
      priority,
      lead,
      startDate,
      targetDate,
    }).then((result) => {
      toastIfFailed(result);
      if (result.kind === 'confirmed' || result.kind === 'queued') {
        void navigate({ to: '/project/$id', params: { id } });
      }
    });
  };

  return (
    <Dialog
      open
      size="lg"
      title="New project"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <form className={styles.dialogForm} onSubmit={submit}>
        <input
          className={styles.titleInput}
          aria-label="Project name"
          placeholder="Project name"
          maxLength={120}
          autoFocus
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
        <input
          className={styles.summaryInput}
          aria-label="Summary"
          placeholder="Add a short summary…"
          maxLength={255}
          value={summary}
          onChange={(event) => {
            setSummary(event.target.value);
          }}
        />
        <div className={styles.pills}>
          <StatusPill value={status} onChange={setStatus} />
          <PriorityPill value={priority} onChange={setPriority} />
          <LeadPill value={lead} users={users} onChange={setLead} />
          <LeadTeamPill value={leadTeam} teams={teams} onChange={setLeadTeam} />
          <DatePill property="Start date" value={startDate} onChange={setStartDate} />
          <DatePill property="Target date" value={targetDate} onChange={setTargetDate} />
        </div>
        {invalidDates && (
          <p role="alert" className={styles.problem}>
            Set a target date on or after the start date
          </p>
        )}
        <div className={styles.dialogFooter}>
          <DialogClose>
            <Button variant="ghost">Cancel</Button>
          </DialogClose>
          <Button
            type="submit"
            variant="primary"
            disabled={name.trim() === '' || leadTeam === '' || invalidDates}
          >
            Create project
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
