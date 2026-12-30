// `Template` rows for the composer and settings tests (PLAN-044). Not a test file.
import { EMPTY_TEMPLATE_DATA, type TemplateData } from '@surface/domain';
import { ENG, id } from './composer-harness.js';

export const templateRow = (
  n: number,
  name: string,
  data: Partial<TemplateData>,
  extra: { readonly note?: string; readonly teamId?: string } = {},
) => ({
  id: id(700 + n),
  teamId: extra.teamId ?? ENG,
  name,
  note: extra.note ?? '',
  kind: 'issue',
  data: { ...EMPTY_TEMPLATE_DATA, ...data },
});
