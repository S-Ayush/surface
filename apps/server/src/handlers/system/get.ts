// `system.get` (SPEC-072 §6): Admins, from a signed-in browser (the executor checks both). The
// service reads each part by itself.
import { systemGet } from '@surface/operations';
import { handler } from '../../executor/context.js';

export default handler(systemGet, (ctx) => ctx.system.read());
