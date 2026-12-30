// Project, then milestone (SPEC-033 §3: "a second picker step offers its milestones"). Used by
// the bound project picker (the pill and `Shift+P`) and by the composer.
import { PropertyPicker, type PropertyPickerOption } from '@surface/ui';
import { useRef, useState } from 'react';
import { NONE } from './picker-options.js';

export function ProjectSteps({
  projects,
  value,
  mixed = false,
  milestonesOf,
  onProject,
  onMilestone,
  onClose,
  onBack,
  onQueryChange,
}: {
  /** The projects, without "No project". */
  projects: readonly PropertyPickerOption[];
  value: string | null;
  /** A selection whose issues are in different projects: nothing is checked (SPEC-022 §3.2). */
  mixed?: boolean;
  milestonesOf: (projectId: string) => readonly { readonly id: string; readonly label: string }[];
  onProject: (id: string | null) => void;
  onMilestone: (id: string | null) => void;
  onClose: () => void;
  onBack?: () => void;
  onQueryChange?: (query: string) => void;
}) {
  const [chosen, setChosen] = useState<string>();
  // The picker calls `onClose` right after `onSelect`: a second step keeps it open.
  const stay = useRef(false);
  const extra = {
    ...(onBack === undefined ? {} : { onBack }),
    ...(onQueryChange === undefined ? {} : { onQueryChange }),
  };
  if (chosen !== undefined) {
    return (
      <PropertyPicker
        key="milestone"
        mode="single"
        label="Set milestone"
        placeholder="Set milestone…"
        value={NONE}
        options={[
          { id: NONE, label: 'No milestone' },
          ...milestonesOf(chosen).map((m) => ({ id: m.id, label: m.label })),
        ]}
        onSelect={(id) => {
          onMilestone(id === NONE ? null : id);
        }}
        onClose={onClose}
        {...extra}
      />
    );
  }
  return (
    <PropertyPicker
      key="project"
      mode="single"
      label="Add to project"
      {...(mixed ? { placeholder: 'Mixed. Search…' } : {})}
      value={mixed ? null : (value ?? NONE)}
      options={[{ id: NONE, label: 'No project', keywords: 'remove clear' }, ...projects]}
      onSelect={(id) => {
        const project = id === NONE ? null : id;
        onProject(project);
        if (project !== null && project !== value && milestonesOf(project).length > 0) {
          stay.current = true;
          setChosen(project);
        }
      }}
      onClose={() => {
        if (stay.current) stay.current = false;
        else onClose();
      }}
      {...extra}
    />
  );
}
