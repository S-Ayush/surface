import { templateUpdate } from '@surface/operations';
import { handler } from '../../executor/context.js';
import { overwriteGuard } from '../overwrite-guard.js';
import { resolved } from '../teams/shared.js';
import { templateAccess, templateOutputs } from './access.js';
import { templateChange } from './change.js';
import { updateTemplate } from './core.js';

export default handler(templateUpdate, async (ctx, input) => {
  const change = await templateChange(ctx, input);
  const template = resolved(ctx.refs['template'], 'template');
  const row = await updateTemplate(templateAccess(ctx), ctx.repo, {
    id: template.id,
    teamId: String(template['teamId']),
    name: input.name,
    note: input.note,
    change,
    assertOverwrite: overwriteGuard(ctx),
  });
  ctx.emit({
    type: 'template.updated',
    subject: { type: 'Template', id: row.id },
    data: { teamId: row.teamId },
  });
  const [output] = await templateOutputs(ctx, [row]);
  return output!;
});
