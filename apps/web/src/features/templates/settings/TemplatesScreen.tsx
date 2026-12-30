// Settings → Team → Templates (SPEC-044 §3.1): the team's templates by name, each with its note
// and a menu. Anyone who sees the team reads them; members and Admins change them.
import { copyTemplateName, TEMPLATE_LIMIT, TEMPLATE_MESSAGES } from '@surface/domain';
import { templateCreate, templateDelete } from '@surface/operations';
import {
  Button,
  Dialog,
  DialogClose,
  EmptyState,
  IconButton,
  Menu,
  SettingsGroup,
  SettingsRow,
  toast,
} from '@surface/ui';
import { Link, useNavigate } from '@tanstack/react-router';
import { FileText, MoreHorizontal } from 'lucide-react';
import { useState } from 'react';
import type { ScreenProps } from '../../../app/screens.js';
import { submitMutation, toastIfFailed } from '../../teams/submit.js';
import { TeamSettingsLayout } from '../../teams/TeamSettingsLayout.js';
import type { TeamDetails } from '../../teams/useTeams.js';
import { usableData, type TemplateItem } from '../model.js';
import { createTemplateInput } from './create-input.js';
import styles from './templates.module.css';
import { useTeamTemplates } from './useTeamTemplates.js';

export function TeamTemplatesScreen({ params }: ScreenProps) {
  return (
    <TeamSettingsLayout teamKey={params['key'] ?? ''}>
      {(details) => <Templates key={details.team.id} details={details} />}
    </TeamSettingsLayout>
  );
}

function Templates({ details }: { readonly details: TeamDetails }) {
  const { team } = details;
  const data = useTeamTemplates(team.id, details.member);
  const navigate = useNavigate();
  const [deleting, setDeleting] = useState<TemplateItem>();
  if (data === null) return null;
  const { store, world, templates, canEdit } = data;
  const full = templates.length >= TEMPLATE_LIMIT;
  const open = (templateId: string) => {
    void navigate({
      to: '/settings/teams/$key/templates/$templateId',
      params: { key: team.key, templateId },
    });
  };

  const duplicate = async (template: TemplateItem) => {
    const own = world.teams.find((t) => t.id === team.id);
    if (own === undefined) return;
    const name = copyTemplateName(
      template.name,
      templates.map((t) => t.name),
    );
    const usable = usableData(world, own, template.data);
    // What `usableData` doesn't read: mentions in the description (SPEC-044 §4).
    const fitted = templateCreate.refit?.(
      createTemplateInput(team.id, name, template.note, usable.data),
      store.readView(),
    );
    const input = templateCreate.input.parse(fitted?.input);
    const dropped = [...usable.dropped, ...(fitted?.dropped ?? [])];
    const result = await submitMutation(store, templateCreate, input);
    toastIfFailed(result);
    if (dropped.length > 0 && result.kind !== 'failed' && result.kind !== 'rejected') {
      toast({ message: `Duplicated without ${dropped.join(', ')}.` });
    }
  };

  const remove = async (template: TemplateItem) => {
    setDeleting(undefined);
    toastIfFailed(await submitMutation(store, templateDelete, { template: template.id }));
  };

  const newButton = canEdit ? (
    <Button size="sm" variant="primary" disabled={full} onClick={() => open('new')}>
      New template
    </Button>
  ) : undefined;

  if (templates.length === 0) {
    return (
      <EmptyState
        icon={<FileText />}
        title="No templates yet"
        description={
          canEdit
            ? `Create one so issues in ${team.key} start complete.`
            : 'Join the team to add templates.'
        }
        action={newButton}
      />
    );
  }

  return (
    <>
      <SettingsGroup
        title="Issue templates"
        actions={newButton}
        description={
          full ? (
            <p className={styles.note}>{TEMPLATE_MESSAGES.limit}</p>
          ) : canEdit ? undefined : (
            <p className={styles.note}>Join the team to edit its templates.</p>
          )
        }
        list
        listLabel={`Templates of ${team.name}`}
      >
        {templates.map((template) => (
          <SettingsRow
            as="li"
            key={template.id}
            label={
              <Link
                className={styles.name}
                to="/settings/teams/$key/templates/$templateId"
                params={{ key: team.key, templateId: template.id }}
              >
                {template.name}
              </Link>
            }
            {...(template.note === '' ? {} : { hint: template.note })}
          >
            {canEdit && (
              <Menu
                align="end"
                trigger={
                  <IconButton
                    aria-label={`${template.name} options`}
                    icon={<MoreHorizontal />}
                    size="sm"
                  />
                }
                items={[
                  { type: 'item', label: 'Edit', onSelect: () => open(template.id) },
                  {
                    type: 'item',
                    label: 'Duplicate',
                    disabled: full,
                    onSelect: () => void duplicate(template),
                  },
                  {
                    type: 'item',
                    label: 'Delete…',
                    onSelect: () => {
                      setDeleting(template);
                    },
                  },
                ]}
              />
            )}
          </SettingsRow>
        ))}
      </SettingsGroup>
      <Dialog
        open={deleting !== undefined}
        onOpenChange={(next) => {
          if (!next) setDeleting(undefined);
        }}
        title={`Delete ${deleting?.name ?? 'template'}?`}
        description="Issues already created from it keep their values."
        size="sm"
        footer={
          <>
            <DialogClose>
              <Button>Cancel</Button>
            </DialogClose>
            <Button
              variant="danger"
              onClick={() => {
                if (deleting !== undefined) void remove(deleting);
              }}
            >
              Delete template
            </Button>
          </>
        }
      />
    </>
  );
}
