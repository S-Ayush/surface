# PLAN-053: Insights

Implements: [SPEC-053](../06-specs/SPEC-053-insights.md) · Status: **Draft** · Date: 2026-12-30 · Milestone: **M5**

Prerequisites on main: the M3 progress queries (done) and, for S2, the rebuilt cycle and project pages. No migration, so no storage slice.

## Slices

### S1: `ProgressGraph` component · M
Scale and tick functions with property tests, the SVG, legend, pointer and keyboard reading, table, states, stories for both themes. Needs: nothing.
**Owns:** `packages/ui/src/components/ProgressGraph/`.
**Hot spots:** `packages/ui/src/index.ts`.

### S2: The graph on cycle and project pages · S
Replace the polylines in `ProgressPanel` and pass each page's dates. Needs: S1.
**Owns:** `apps/web/src/features/planning/ProgressPanel.tsx`.
**Hot spots:** `planning/CyclePages.tsx`, `planning/projects/ProjectSidebar.tsx`.

## Migration & rollback

None.

## Test plan

| AC / E | Test |
|---|---|
| AC-1, AC-3, E-4 | `apps/web/test/progress-panel.test.tsx` |
| AC-2, AC-5, E-1, E-2, E-5 | `packages/ui/src/components/ProgressGraph/ProgressGraph.test.tsx` |
| AC-4, E-3 | `packages/ui/src/components/ProgressGraph/scale.prop.test.ts` |

## Risks & mitigations

| Risk | Mitigation |
|---|---|
| The page rebuilds change `ProgressPanel` at the same time | S1 touches no page; S2 waits for both rebuilds |
