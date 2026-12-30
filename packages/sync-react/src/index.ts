// React bindings for the sync store (ADR-0017): hooks for PLAN-005 and the
// sync inspector panel (SPEC-002 §5.4).
export { SyncStoreProvider, useSyncStore } from './context.js';
export {
  useBootstrapProgress,
  useConnectionState,
  useContent,
  useInspector,
  useIssueContent,
  usePendingCount,
  usePrefetchContent,
  usePrefetchOnHover,
  useStorageWarning,
  useTeamLoadState,
} from './hooks.js';
export type { HoverPrefetch, IssueContent } from './hooks.js';
export { usePresence } from './presence.js';
export type { Presence } from './presence.js';
export { SyncInspector } from './SyncInspector.js';
export type { SyncInspectorProps } from './SyncInspector.js';
export { inspectorAllowed } from './gate.js';
export type { InspectorGate } from './gate.js';
