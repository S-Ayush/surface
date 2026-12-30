import { templateCreate } from '@surface/operations';
import { uuidv7 } from '../../db/uuidv7.js';
import { handler } from '../../executor/context.js';
import { resolved } from '../teams/shared.js';
import { creatorOf } from '../issues/shared.js';
import { templateAccess, templateOutputs } from './access.js';
import { templateChange } from './change.js';
import { createTemplate } from './core.js';

export default handler(templateCreate, async (ctx, input) => {
  // Converted and validated before any lock.
  const change = await templateChange(ctx, input);
  const row = await createTemplate(templateAccess(ctx), ctx.repo, {
    id: input.id ?? uuidv7(),
    teamId: resolved(ctx.refs['team'], 'team').id,
    name: input.name,
    note: input.note ?? '',
    creatorId: creatorOf(ctx),
    change,
  });
  ctx.emit({
    type: 'template.created',
    subject: { type: 'Template', id: row.id },
    data: { teamId: row.teamId },
  });
  const [output] = await templateOutputs(ctx, [row]);
  return output!;
});
