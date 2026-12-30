// The Overview tab (SPEC-033 §7): icon, title, summary, property pills, description, milestones.
import { COLOR_HUES, projectNameSchema } from '@surface/domain';
import { Popover, PopoverContent, PopoverTrigger, ViewIconPicker } from '@surface/ui';
import { useState, type KeyboardEvent } from 'react';
import { loadEmojiLazy } from '../../comments/editor-host.js';
import { ProjectOverview } from '../ProjectOverview.js';
import { Milestones } from './Milestones.js';
import { DatePill, LeadPill, MembersPill, PriorityPill, StatusPill } from './pills.js';
import { ProjectIcon } from './ProjectIcon.js';
import styles from './projects.module.css';
import type { ProjectActions, ProjectFacts } from './types.js';

/** A borderless field that saves on Enter or blur; Esc puts the stored text back. */
function InlineField({
  value,
  label,
  placeholder,
  maxLength,
  className,
  onSave,
}: {
  value: string;
  label: string;
  placeholder: string;
  maxLength: number;
  className: string | undefined;
  onSave: (value: string) => void;
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') event.currentTarget.blur();
    if (event.key === 'Escape') {
      event.stopPropagation();
      event.currentTarget.value = value;
      event.currentTarget.blur();
    }
  };
  return (
    <input
      // A change from elsewhere starts the field again from the new text.
      key={value}
      className={className}
      aria-label={label}
      placeholder={placeholder}
      maxLength={maxLength}
      defaultValue={value}
      onKeyDown={onKeyDown}
      onBlur={(event) => {
        const next = event.target.value.trim();
        if (next !== value) onSave(next);
        else event.target.value = value;
      }}
    />
  );
}

export function ProjectMain({
  project,
  actions,
}: {
  project: ProjectFacts;
  actions: ProjectActions;
}) {
  const [picking, setPicking] = useState(false);
  return (
    <div className={styles.document}>
      <Popover open={picking} onOpenChange={setPicking}>
        <PopoverTrigger>
          <button type="button" className={styles.iconTile} aria-label="Change icon and color">
            <ProjectIcon icon={project.icon} color={project.color} />
          </button>
        </PopoverTrigger>
        <PopoverContent aria-label="Icon and color">
          <ViewIconPicker
            icon={project.icon}
            color={project.color}
            customColor={false}
            loadEmoji={loadEmojiLazy}
            onIconChange={(icon) => {
              actions.update({ icon });
            }}
            onColorChange={(value) => {
              const color = COLOR_HUES.find((hue) => hue === value);
              if (color !== undefined) actions.update({ color });
            }}
            onClose={() => {
              setPicking(false);
            }}
          />
        </PopoverContent>
      </Popover>
      <InlineField
        label="Project name"
        placeholder="Project name"
        maxLength={120}
        className={styles.titleInput}
        value={project.name}
        onSave={(value) => {
          const name = projectNameSchema.safeParse(value);
          if (name.success) actions.update({ name: name.data });
        }}
      />
      <InlineField
        label="Summary"
        placeholder="Add a short summary…"
        maxLength={255}
        className={styles.summaryInput}
        value={project.summary}
        onSave={(summary) => {
          actions.update({ summary });
        }}
      />
      <div className={styles.pills}>
        <StatusPill
          value={project.status}
          onChange={(status) => {
            actions.update({ status });
          }}
        />
        <PriorityPill
          value={project.priority}
          onChange={(priority) => {
            actions.update({ priority });
          }}
        />
        <LeadPill
          value={project.leadId}
          users={project.users}
          onChange={(lead) => {
            actions.update({ lead });
          }}
        />
        <MembersPill
          values={project.memberIds}
          users={project.users}
          onApply={actions.setMembers}
        />
        <DatePill
          property="Target date"
          value={project.targetDate}
          onChange={(targetDate) => {
            actions.update({ targetDate });
          }}
        />
      </div>
      <ProjectOverview projectId={project.id} />
      <Milestones projectId={project.id} milestones={project.milestones} />
    </div>
  );
}
