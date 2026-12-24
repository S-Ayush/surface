// PLAN-022 S17 (SPEC-022 §3.3, AC-17): what the bulk action bar shows. Written, not run.
import { describe, expect, it } from 'vitest';
import { barActions, barLabel, barSummary } from '../src/features/issues/bulk-bar-model.js';

describe('the bulk action bar', () => {
  it('shows nothing when no issue is selected', () => {
    expect(barActions({ count: 0, estimate: true })).toEqual([]);
  });

  it('holds the property actions, then Delete, in the order of the spec', () => {
    expect(barActions({ count: 12, estimate: false })).toEqual([
      'status',
      'priority',
      'assignee',
      'labels',
      'dueDate',
      'delete',
    ]);
  });

  it('adds Estimate, after Labels, only when the selection allows an estimate', () => {
    expect(barActions({ count: 3, estimate: true })).toEqual([
      'status',
      'priority',
      'assignee',
      'labels',
      'estimate',
      'dueDate',
      'delete',
    ]);
  });

  it('holds Restore on the archive page, and Delete only when an archived issue is selected', () => {
    expect(barActions({ count: 2, estimate: true, archive: { anyArchived: false } })).toEqual([
      'restore',
    ]);
    expect(barActions({ count: 2, estimate: true, archive: { anyArchived: true } })).toEqual([
      'restore',
      'delete',
    ]);
  });

  it('names the toolbar and the count', () => {
    expect(barLabel(12)).toBe('Bulk actions for 12 issues');
    expect(barLabel(1)).toBe('Bulk actions for 1 issue');
    expect(barSummary({ count: 12 })).toBe('12 selected');
    expect(barSummary({ count: 50, moreNotLoaded: true })).toBe('50 selected · more not loaded');
  });
});
