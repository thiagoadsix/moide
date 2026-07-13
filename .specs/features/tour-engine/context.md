# Tour Engine — User Decisions (Gray Areas)

Decisions captured 2026-07-13 during Specify phase.

## G1 — First-run trigger behavior

**Decision:** Welcome dialog first.
On first launch (no completed onboarding tour in settings), show a small pt-BR welcome card — "Fazer um tour pelo app?" with [Começar tour] / [Pular] — instead of auto-starting the overlay. Choosing "Pular" marks the tour completed (never re-offered until version bump). Affects TOUR-01 AC1.

## G2 — Replay entry point

**Decision:** Settings section.
Replay lives as a "Ajuda / Tours" section inside the existing SettingsPanel. No new TitleBar chrome in v1. Affects TOUR-03 AC1.

## G3 — v1 ship scope

**Decision:** Everything — TOUR-01 through TOUR-05, including contextual feature tours.
P3 contextual tours are promoted into the v1 release scope (priority labels in spec stay as documentation of relative importance, but all ship together).

## Standing constraints (from conversation)

- Engine/content separation is the core architectural requirement — adding tours must never require engine edits.
- Anchors via `data-tour` DOM attributes; missing anchor = skip step, never crash.
- Persistence in AppSettings (zod schema in `packages/protocol`, daemon-persisted) — not localStorage.
- Tour copy in pt-BR (repo convention for user-facing strings).
- Own engine preferred over external dependency (driver.js) unless Design finds a blocker.
