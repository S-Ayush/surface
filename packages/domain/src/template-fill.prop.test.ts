// AC-4: whatever templates are applied, switched and removed, a field the person set never changes.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  clearTemplate,
  fillFromTemplate,
  TEMPLATE_FIELDS,
  touchedFields,
  type TemplateFields,
  type TemplateFilled,
} from './template-fill.js';
import { EMPTY_TEMPLATE_DATA, type TemplateData } from './template.js';

const id = fc.constantFrom(
  '0190aaaa-0000-7000-8000-000000000001',
  '0190aaaa-0000-7000-8000-000000000002',
);
const text = fc.constantFrom('', 'a', 'b');
const data: fc.Arbitrary<TemplateData> = fc.record({
  title: text,
  description: fc.option(
    fc.constant({ type: 'doc', content: [{ type: 'paragraph', content: [] }] }),
    { nil: null },
  ),
  statusId: fc.option(id, { nil: null }),
  priority: fc.integer({ min: 0, max: 4 }),
  assigneeId: fc.option(id, { nil: null }),
  labelIds: fc.uniqueArray(id, { maxLength: 2 }),
  estimate: fc.option(fc.integer({ min: 1, max: 3 }), { nil: null }),
  projectId: fc.option(id, { nil: null }),
});
const step = fc.oneof(
  fc.record({ kind: fc.constant('apply' as const), data }),
  fc.record({ kind: fc.constant('remove' as const) }),
  fc.record({
    kind: fc.constant('type' as const),
    data,
    field: fc.constantFrom(...TEMPLATE_FIELDS),
  }),
);

describe('template filling (property)', () => {
  it('never changes a field the person set', () => {
    fc.assert(
      fc.property(fc.array(step, { maxLength: 12 }), (steps) => {
        let state: TemplateFields = { ...EMPTY_TEMPLATE_DATA };
        let filled: TemplateFilled = {};
        const touched = new Set<(typeof TEMPLATE_FIELDS)[number]>();
        const set = new Map<string, unknown>();
        for (const next of steps) {
          if (next.kind === 'type') {
            const after = { ...state, [next.field]: next.data[next.field] };
            for (const field of touchedFields(state, after)) {
              touched.add(field);
              set.set(field, after[field]);
            }
            state = after;
          } else {
            state = clearTemplate(state, filled, touched);
            filled = {};
            if (next.kind === 'apply') {
              const result = fillFromTemplate(state, next.data, touched);
              ({ state, filled } = result);
            }
          }
          for (const [field, value] of set) {
            expect(state[field as keyof TemplateFields]).toEqual(value);
          }
        }
        // Removing the last template leaves exactly what the person set.
        const left = clearTemplate(state, filled, touched);
        for (const field of TEMPLATE_FIELDS) {
          if (!touched.has(field)) expect(left[field]).toEqual(EMPTY_TEMPLATE_DATA[field]);
        }
      }),
      propertyParameters({ numRuns: 300, seed: 4404 }),
    );
  });
});
