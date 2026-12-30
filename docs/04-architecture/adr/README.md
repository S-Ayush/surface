# Architecture Decision Records

| ADR | Title |
|---|---|
| [0001](0001-monorepo-typescript.md) | Monorepo & TypeScript |
| [0002](0002-sync-strategy.md) | Sync strategy (full metadata replica clause superseded by 0020) |
| [0003](0003-client-state-mobx.md) | Client state with MobX |
| [0004](0004-web-stack.md) | Web application stack |
| [0005](0005-api-surface.md) | API surface |
| [0006](0006-postgres-drizzle.md) | PostgreSQL + Drizzle |
| [0007](0007-auth.md) | Authentication |
| [0008](0008-search.md) | Search (superseded by 0031) |
| [0009](0009-editor-tiptap.md) | Rich text editor |
| [0010](0010-jobs-pg-boss.md) | Background jobs (queue list superseded by 0024) |
| [0011](0011-operation-registry.md) | Operation Registry |
| [0012](0012-mcp-shape.md) | MCP shape |
| [0013](0013-deployment-docker.md) | Deployment & packaging |
| [0014](0014-file-storage.md) | File storage (superseded by 0021) |
| [0015](0015-client-model-immutability.md) | Client model immutability (supersedes the enforcement clause of 0003) |
| [0016](0016-sync-simulation-harness.md) | Where the sync simulation harness lives (`tests/sync-sim`) |
| [0017](0017-sync-react-package.md) | Where the sync inspector and UI hooks live (`@surface/sync-react`) |
| [0018](0018-offline-start.md) | Opening the app while the server can't be reached (remembered session) |
| [0019](0019-offline-app-cache.md) | Keeping the app's own files in the browser (offline app cache) |
| [0020](0020-partial-issue-sync.md) | Partial issue sync: your teams up front, other issues on demand (supersedes the full-metadata clause of 0002; the on-demand team limit superseded in part by 0028) |
| [0021](0021-issue-files.md) | Issue files: claiming, background previews and the byte protocol (supersedes 0014) |
| [0022](0022-purge-content-unlogged.md) | Purging an issue logs no `D` for its content rows (exception to architecture rule 2) |
| [0023](0023-document-migration-unlogged.md) | Document schema migrations rewrite synced rows without logging them (exception to architecture rule 2) |
| [0024](0024-job-queues.md) | Job queue names and the M1 queues (supersedes the queue list of 0010) |
| [0025](0025-opaque-draft-ids.md) | Opaque ids in draft operations (exception to registry rule 4) |
| [0026](0026-open-source-mit.md) | Surface is open source under MIT |
| [0027](0027-shared-manual-order.md) | Shared manual order of issues (`position` on `issue.update`, key limit and re-spacing) |
| [0028](0028-views-pin-teams.md) | Views pin the teams they show (partly supersedes the on-demand team limit of 0020) |
| [0029](0029-bulk-issue-operations.md) | Bulk issue operations with per-issue outcomes |
| [0030](0030-undo-redo-inverse-operations.md) | Undo and redo as inverse operations |
| [0031](0031-search-partial-replica.md) | Search across a partial replica (supersedes 0008) |
| [0032](0032-api-keys.md) | Personal API keys (server-only storage, permissions, session-only operations, locking) |
| [0033](0033-mcp-transport.md) | MCP transport, complete results and safe retries |
| [0034](0034-checked-label-group-ids.md) | Checked label group ids in view displays (exception to registry rule 4) |
| [0035](0035-cross-team-links.md) | Cross-team links under union sync groups |
| [0036](0036-server-only-identifier-aliases.md) | Identifier aliases are server-only |
| [0037](0037-m3-job-queues.md) | M3 job queues (adds to the queue list of 0024) |
| [0038](0038-project-visibility.md) | Project visibility |
| [0039](0039-ids-filtered-by-the-handler.md) | Ids the handler filters by visibility (exception to registry rule 4) |
| [0040](0040-m4-job-queues.md) | M4 job queues (adds to the queue list of 0024 and 0037) |
| [0041](0041-restore-unlogged.md) | A restore replaces synced tables without logging the rows |
| [0042](0042-audit-list-registry-exceptions.md) | Audit list: own page shape and a raw target id |
| [0043](0043-template-documents-in-migrations.md) | Template descriptions in document migrations |
| [0050](0050-fields-omitted-when-null.md) | A model may leave a null field off the row |

Format: context → options → decision → consequences. An accepted ADR is never edited in substance; a new ADR supersedes it.
