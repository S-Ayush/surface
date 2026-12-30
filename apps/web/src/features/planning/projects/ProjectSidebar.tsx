// The project page's right column: Properties, Milestones and Progress cards.
import { ProgressBar } from '@surface/ui';
import type { ReactNode } from 'react';
import { ProgressPanel } from '../ProgressPanel.js';
import { milestoneProgress } from './format.js';
import { DatePill, LeadPill, MembersPill, PriorityPill, StatusPill, TeamsPill } from './pills.js';
import styles from './projects.module.css';
import type { ProjectActions, ProjectFacts } from './types.js';

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={styles.card} aria-label={title}>
      <h2 className={styles.cardTitle}>{title}</h2>
      {children}
    </section>
  );
}

function Property({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.property}>
      <span className={styles.propertyLabel}>{label}</span>
      <span className={styles.propertyValue}>{children}</span>
    </div>
  );
}

export function ProjectSidebar({
  project,
  actions,
  progress,
}: {
  project: ProjectFacts;
  actions: ProjectActions;
  progress: Parameters<typeof ProgressPanel>[0]['state'];
}) {
  return (
    <aside className={styles.sidebar} aria-label="Project properties">
      <Card title="Properties">
        <Property label="Status">
          <StatusPill
            variant="panel"
            value={project.status}
            onChange={(status) => {
              actions.update({ status });
            }}
          />
        </Property>
        <Property label="Priority">
          <PriorityPill
            variant="panel"
            value={project.priority}
            onChange={(priority) => {
              actions.update({ priority });
            }}
          />
        </Property>
        <Property label="Lead">
          <LeadPill
            variant="panel"
            value={project.leadId}
            users={project.users}
            onChange={(lead) => {
              actions.update({ lead });
            }}
          />
        </Property>
        <Property label="Members">
          <MembersPill
            variant="panel"
            values={project.memberIds}
            users={project.users}
            onApply={actions.setMembers}
          />
        </Property>
        <Property label="Teams">
          <TeamsPill
            variant="panel"
            values={project.teamIds}
            teams={project.teams}
            onApply={actions.setTeams}
          />
        </Property>
        <Property label="Start">
          <DatePill
            variant="panel"
            property="Start date"
            value={project.startDate}
            onChange={(startDate) => {
              actions.update({ startDate });
            }}
          />
        </Property>
        <Property label="Target">
          <DatePill
            variant="panel"
            property="Target date"
            value={project.targetDate}
            onChange={(targetDate) => {
              actions.update({ targetDate });
            }}
          />
        </Property>
      </Card>
      <Card title="Milestones">
        {project.milestones.length === 0 ? (
          <p className={styles.muted}>Add milestones to split the project into stages.</p>
        ) : (
          <ul className={styles.cardList}>
            {project.milestones.map((m) => (
              <li key={m.id} className={styles.cardMilestone}>
                <span className={styles.ellipsis}>{m.name}</span>
                <span className={styles.muted}>{milestoneProgress(m)}</span>
                <ProgressBar value={m.percent} aria-label={`${m.name} completed`} />
              </li>
            ))}
          </ul>
        )}
      </Card>
      {progress.kind !== 'loading' && (
        <Card title="Progress">
          <div className={styles.progress}>
            <ProgressPanel state={progress} />
          </div>
        </Card>
      )}
    </aside>
  );
}
