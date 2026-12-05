## Summary

<!-- Briefly describe what this PR changes and why. -->

## Architectural Guardrails Checklist

- [ ] Strictly `schemaVersion: 2` native (zero V1 shims / `driveFileId` / `quickNote`)
- [ ] Zero `mediaBlobs.toArray()` or `db.backendDB()` calls
- [ ] Workbox precache hygiene preserved (`npm run check:precache` passes)
- [ ] Mobile ergonomics (`375px`, `>= 44×44px` primary touch targets, `max-md:text-base`) & WCAG AA contrast verified in both Dark Studio & Outdoor Light
- [ ] All `Escape` handling routed through `OverlayContext` 7-layer stack
- [ ] `npm run verify` passes cleanly (`lint`, `typecheck`, `vitest`, `build`, `check:precache`, `check:guardrails`)

## Testing Notes

<!-- List unit tests / Playwright E2E / manual browser checks performed. -->
