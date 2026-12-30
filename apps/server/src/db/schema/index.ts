// Drizzle schema: every table the server owns, exported from here.
// Tables arrive with their slices (sync tables in PLAN-002, workspace, identity and teams in PLAN-001 S1).
export * from './debug.js';
export * from './outbox.js';
export * from './idempotency.js';
export * from './sync.js';
export * from './workspace.js';
export * from './auth.js';
export * from './files.js';
export * from './issues.js';
export * from './drafts.js';
export * from './comments.js';
export * from './attachments.js';
export * from './views.js';
export * from './api-keys.js';
export * from './view-preferences.js';
export * from './favorites.js';
export * from './recents.js';
export * from './templates.js';
export * from './notifications.js';
export * from './cycles.js';
export * from './projects.js';
export * from './documents.js';
export * from './issue-relations.js';
export * from './audit.js';
export * from './system.js';
