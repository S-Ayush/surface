// Operation Registry (SPEC-003, ADR-0011): one definition drives every surface.
export * from './catalog.js';
export * from './define.js';
export * from './domains.js';
export * from './fields.js';
export * from './issue-filter-row.js';
export * from './list.js';
export * from './optimistic.js';
export * from './permission.js';
export * from './registry.js';
export * from './schema.js';
export * from './skipped.js';
export * from './suggest.js';
export * from './ui.js';
export * from './ops/index.js';
export * from './ops/favorite.js';
export * from './ops/recent.js';
export { viewDelete, VIEW_DELETE_FORBIDDEN_MESSAGE } from './ops/view.js';
export * from './ops/search.js';
