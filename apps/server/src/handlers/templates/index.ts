import templateCreate from './create.js';
import templateDelete from './delete.js';
import templateGet from './get.js';
import templateList from './list.js';
import templateUpdate from './update.js';

export const TEMPLATE_HANDLERS = [
  templateList,
  templateGet,
  templateCreate,
  templateUpdate,
  templateDelete,
];
