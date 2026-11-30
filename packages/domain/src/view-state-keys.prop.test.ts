// PLAN-020 S1, SPEC-020 AC-28 (property part): every key a builder makes parses back to the same
// parts, and the kinds never collide.
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { STATUS_CATEGORIES } from './status-category.js';
import {
  idKey,
  labelNameKey,
  namedStatusKey,
  NONE_KEY,
  parseGroupKey,
  valueKey,
} from './view-state-keys.js';

// Names a user can type: any text but NUL and unpaired surrogates, which `parseGroupKey` refuses.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const name = fc
  .string({ unit: 'binary', minLength: 1, maxLength: 50 })
  .filter((text) => !text.includes('\u0000') && !LONE_SURROGATE.test(text));

describe('group keys (properties)', () => {
  it('round-trips every tag, whatever the name holds', () => {
    fc.assert(
      fc.property(
        fc.uuid(),
        fc.constantFrom(...STATUS_CATEGORIES),
        name,
        fc.oneof(name, fc.integer({ min: 0, max: 4 })),
        (id, category, text, value) => {
          expect(parseGroupKey(idKey(id))).toEqual({ kind: 'id', id });
          expect(parseGroupKey(namedStatusKey(category, text))).toEqual({
            kind: 'status',
            category,
            name: text,
          });
          expect(parseGroupKey(labelNameKey(text))).toEqual({ kind: 'label', name: text });
          expect(parseGroupKey(valueKey(value))).toEqual({ kind: 'value', value: String(value) });
        },
      ),
      propertyParameters({ seed: 20_011, numRuns: 500 }),
    );
  });

  it('never reads a name-bearing key as the No-value key, or one kind as another', () => {
    fc.assert(
      fc.property(name, fc.constantFrom(...STATUS_CATEGORIES), (text, category) => {
        const kinds = [
          parseGroupKey(labelNameKey(text)).kind,
          parseGroupKey(namedStatusKey(category, text)).kind,
          parseGroupKey(valueKey(text)).kind,
        ];
        expect(kinds).toEqual(['label', 'status', 'value']);
        expect(labelNameKey(text)).not.toBe(NONE_KEY);
      }),
      propertyParameters({ seed: 20_012, numRuns: 300 }),
    );
  });

  it('never throws, and reads text without a known tag as unreadable', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 120 }), (text) => {
        const parsed = parseGroupKey(text);
        if (!/^(id|status|label|value):/.test(text) && text !== NONE_KEY) {
          expect(parsed.kind).toBe('unreadable');
        }
      }),
      propertyParameters({ seed: 20_013, numRuns: 500 }),
    );
  });
});
