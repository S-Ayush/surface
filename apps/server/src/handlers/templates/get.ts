import { readTemplateData } from '@surface/domain';
import { templateGet } from '@surface/operations';
import { eq } from 'drizzle-orm';
import { templates } from '../../db/schema/index.js';
import { handler } from '../../executor/context.js';
import { resolved } from '../teams/shared.js';
import { templateOutputs } from './access.js';

export default handler(templateGet, async (ctx) => {
  // Resolved and visible at step 7; read without the lock a mutation would take.
  const { id } = resolved(ctx.refs['template'], 'template');
  const [row] = await ctx.tx.select().from(templates).where(eq(templates.id, id));
  const [output] = await templateOutputs(ctx, row === undefined ? [] : [row]);
  if (row === undefined || output === undefined) {
    throw new Error(`Template ${id} resolved but could not be read`);
  }
  const document = readTemplateData(row.data).description;
  return { ...output, document: document === null ? null : { ...document, type: 'doc' as const } };
});
