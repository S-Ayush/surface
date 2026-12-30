// Apart from model.ts, which imports the composer's rules, so the composer can name this type.
import type { TemplateData } from '@surface/domain';

export interface TemplateItem {
  readonly id: string;
  readonly teamId: string;
  readonly name: string;
  readonly note: string;
  readonly data: TemplateData;
}
