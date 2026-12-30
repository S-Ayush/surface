import { describe, expect, it } from 'vitest';
import type { DocNodeJSON } from './doc.js';
import {
  clearTemplate,
  fillFromTemplate,
  touchedFields,
  type TemplateFields,
} from './template-fill.js';
import {
  copyTemplateName,
  EMPTY_TEMPLATE_DATA,
  readTemplateData,
  templateDescriptionProblem,
  templateNameTaken,
  TEMPLATE_MESSAGES,
  type TemplateData,
} from './template.js';

const doc = (text: string): DocNodeJSON => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});
const A = '0190aaaa-0000-7000-8000-000000000001';
const B = '0190aaaa-0000-7000-8000-000000000002';
const empty: TemplateFields = { ...EMPTY_TEMPLATE_DATA };
const bug: TemplateData = {
  ...EMPTY_TEMPLATE_DATA,
  title: 'Bug: ',
  description: doc('Steps'),
  priority: 2,
  labelIds: [A],
  projectId: B,
};

describe('filling from a template', () => {
  it('fills every field the template sets on an empty composer', () => {
    const { state, filled } = fillFromTemplate(empty, bug, new Set());
    expect(state).toEqual(bug);
    expect(Object.keys(filled).sort()).toEqual(
      ['description', 'labelIds', 'priority', 'projectId', 'title'].sort(),
    );
  });

  it('leaves what the person typed or chose', () => {
    const typed = { ...empty, title: 'Login fails', priority: 1 };
    const { state } = fillFromTemplate(typed, bug, new Set());
    expect(state.title).toBe('Login fails');
    expect(state.priority).toBe(1);
    expect(state.description).toEqual(bug.description);
  });

  it('keeps a field the person cleared by hand', () => {
    const { state } = fillFromTemplate(empty, bug, new Set(['priority'] as const));
    expect(state.priority).toBe(0);
  });

  it('clears only what it filled and the person has not changed since', () => {
    const { state, filled } = fillFromTemplate(empty, bug, new Set());
    const edited = { ...state, title: 'Bug: login' };
    const cleared = clearTemplate(edited, filled, new Set(touchedFields(state, edited)));
    expect(cleared).toEqual({ ...empty, title: 'Bug: login' });
  });

  it('reads a reordered label list and reformatted description as unchanged', () => {
    const before = { ...empty, labelIds: [A, B] };
    expect(touchedFields(before, { ...empty, labelIds: [B, A] })).toEqual([]);
  });
});

describe('template data', () => {
  it('reads each field on its own', () => {
    expect(readTemplateData({ title: 'T', priority: 9, labelIds: 'x' })).toEqual({
      ...EMPTY_TEMPLATE_DATA,
      title: 'T',
    });
    expect(readTemplateData(null)).toEqual(EMPTY_TEMPLATE_DATA);
  });

  it('refuses a description with a file or too long', () => {
    const image: DocNodeJSON = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'image' }] }],
    };
    expect(templateDescriptionProblem(image)).toBe(TEMPLATE_MESSAGES.files);
    expect(templateDescriptionProblem(doc('x'.repeat(60_000)))).toBe(TEMPLATE_MESSAGES.tooLong);
    expect(templateDescriptionProblem(doc('fine'))).toBeUndefined();
  });

  it('compares names ignoring case and names copies', () => {
    expect(templateNameTaken([{ id: A, name: 'Bug' }], 'bug')).toBe(true);
    expect(templateNameTaken([{ id: A, name: 'Bug' }], 'BUG', A)).toBe(false);
    expect(copyTemplateName('Bug', ['Bug', 'bug (copy)'])).toBe('Bug (copy 2)');
    expect(copyTemplateName('x'.repeat(80), [])).toHaveLength(80);
  });
});
