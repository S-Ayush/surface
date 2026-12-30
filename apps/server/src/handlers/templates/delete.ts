import { templateDelete } from '@surface/operations';
import { handler } from '../../executor/context.js';
import { resolved } from '../teams/shared.js';
import { templateAccess } from './access.js';
import { deleteTemplate } from './core.js';

export default handler(templateDelete, async (ctx) => {
  const template = resolved(ctx.refs['template'], 'template');
  const teamId = String(template['teamId']);
  const output = await deleteTemplate(templateAccess(ctx), ctx.repo, { id: template.id, teamId });
  ctx.emit({
    type: 'template.deleted',
    subject: { type: 'Template', id: output.id },
    data: { teamId },
  });
  return output;
});
