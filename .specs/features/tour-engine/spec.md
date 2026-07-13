# In-App Tutorial (Tour Engine) Specification

## Problem Statement

New moIDE users land in a dense cockpit UI (sessions, adapters, panes, settings) with no guidance on what each part does. There is no onboarding, so feature discovery depends on trial and error. We need an in-app tutorial that explains how each thing works — including Settings — and that can grow incrementally as the product evolves.

## Goals

- [ ] A first-run guided tour covering the core UI (sidebar, session creation, adapters, panes, settings entry) that a new user can complete in under 3 minutes
- [ ] A tour system where adding/changing tutorial content requires touching only data definitions — never the engine
- [ ] Tour progress persisted so users are never re-prompted for content they already saw (until content is intentionally re-versioned)

## Out of Scope

| Feature | Reason |
| ------- | ------ |
| Help mode (persistent hover `?` tooltips on every control) | Separate feature; anchor infrastructure built here will support it later |
| Video/animated tutorials | Content form out of scope; engine is text/spotlight-based |
| Interactive "do it yourself" checklists (user must perform action to advance) | v2 candidate; v1 steps advance via Next/Prev only |
| Localization beyond pt-BR | App copy is pt-BR by convention; i18n is a separate effort |

---

## User Stories

### P1: First-run onboarding tour ⭐ MVP

**User Story**: As a new user, I want a guided walkthrough of the main UI on first launch so that I understand what each area does without reading docs.

**Why P1**: This is the core ask — without a first tour, the engine has no user value.

**Acceptance Criteria**:

1. WHEN the app starts and the onboarding tour was never completed THEN the system SHALL offer/start the onboarding tour (exact trigger behavior: see context.md, gray area G2)
2. WHEN a tour step is active THEN the system SHALL visually highlight the target element (spotlight/cutout) and show a popover with title, body (pt-BR), step counter, and Next/Prev/Skip controls
3. WHEN the user clicks "Next" on the last step THEN the system SHALL mark the tour completed and remove all overlay UI
4. WHEN the user clicks "Skip" or presses Escape THEN the system SHALL end the tour and mark it completed (not re-offered on next launch)
5. WHEN a step's target element is not present in the DOM THEN the system SHALL skip that step automatically without error

**Independent Test**: Fresh profile (no persisted settings) → launch app → tour offers/starts → walk all steps → relaunch → tour does not reappear.

---

### P1: Tour progress persistence

**User Story**: As a returning user, I want the app to remember which tours I completed so that I am not shown the same tutorial twice.

**Why P1**: Without persistence the tour re-triggers every launch — worse than no tour.

**Acceptance Criteria**:

1. WHEN a tour is completed or skipped THEN the system SHALL persist `{ tourId: version }` in AppSettings (daemon-persisted, `packages/protocol`)
2. WHEN the app starts and a tour's persisted version >= its current definition version THEN the system SHALL NOT auto-trigger that tour
3. WHEN a tour definition's version is bumped above the persisted version THEN the system SHALL treat the tour as not completed (re-offer)
4. WHEN the daemon is unreachable at completion time THEN the system SHALL not crash; completion state MAY be lost (documented limitation) or buffered until reconnect (decide in Design)

**Independent Test**: Complete tour → verify settings payload contains tour id + version → bump version in definitions → relaunch → tour re-offered.

---

### P2: Replay tours on demand

**User Story**: As any user, I want to re-run any tour from a help entry point so that I can revisit explanations when I forget how something works.

**Why P2**: Important for discoverability, but the MVP delivers value without it.

**Acceptance Criteria**:

1. WHEN the user opens the help entry point (location: gray area G3) THEN the system SHALL list all registered tours with name and description
2. WHEN the user selects a tour THEN the system SHALL start it from step 1 regardless of completion state
3. WHEN a replayed tour ends THEN the system SHALL persist completion as usual

**Independent Test**: Complete onboarding → open help entry → replay → tour runs again from step 1.

---

### P2: Settings tour

**User Story**: As a user, I want a tour explaining each Settings section so that I understand what every option controls.

**Why P2**: Explicitly requested ("e os settings tbm"), but depends on the engine + onboarding shipping first.

**Acceptance Criteria**:

1. WHEN the settings tour starts and the Settings panel is closed THEN the system SHALL open the Settings panel automatically (step `before` action)
2. WHEN each step activates THEN the system SHALL highlight the corresponding settings section (General, Git, Adapters, ...) with an explanation of its options
3. WHEN the tour ends THEN the system SHALL leave the Settings panel in the state the tour put it in (no forced close)

**Independent Test**: With Settings closed, start settings tour → panel opens → steps walk each section.

---

### P3: Contextual feature tours

**User Story**: As an existing user, I want a short tour to appear once when I first use a newly shipped feature area so that I learn new capabilities incrementally.

**Why P3**: This is the "incremental growth" mechanism; valuable but only after core tours exist.

**Acceptance Criteria**:

1. WHEN a screen/area with an attached contextual tour is first visited and that tour is not completed THEN the system SHALL offer the mini-tour once
2. WHEN the user dismisses a contextual tour offer THEN the system SHALL mark it completed and never re-offer (until version bump)

---

## Edge Cases

- WHEN the window is resized or the target element moves during a step THEN the system SHALL reposition spotlight and popover to follow the target
- WHEN a step's target is inside a closed/hidden container THEN the step's `before` action SHALL open it; if still absent after the action, the step is skipped (per TOUR-01 AC5)
- WHEN every step of a tour has a missing target THEN the system SHALL end the tour silently and mark it completed (avoid retrigger loop)
- WHEN a tour is active and the user interacts with the app underneath (e.g., a session dies, a WS reconnect happens) THEN the tour SHALL remain functional; if its target disappears it advances per the missing-target rule
- WHEN persisted settings contain a tour id that no longer exists in definitions THEN the system SHALL ignore it (no crash, no cleanup required)
- WHEN two triggers coincide (e.g., first-run onboarding + contextual tour) THEN the system SHALL run only one tour at a time; onboarding wins

---

## Requirement Traceability

| Requirement ID | Story | Phase | Status |
| -------------- | ----- | ----- | ------ |
| TOUR-01 | P1: First-run onboarding tour | Execute | Verified |
| TOUR-02 | P1: Tour progress persistence | Execute | Verified |
| TOUR-03 | P2: Replay tours on demand | Execute | Verified |
| TOUR-04 | P2: Settings tour | Execute | Verified |
| TOUR-05 | P3: Contextual feature tours | Execute | Verified |

**Coverage:** 5 total, all mapped to tasks T1–T15, all verified.

---

## Success Criteria

- [ ] New user completes onboarding tour in < 3 minutes and can create a session unaided afterwards
- [ ] Adding a new tour or step requires changes only in `tours/definitions` (+ `data-tour` attributes) — zero engine edits
- [ ] Zero tour-related crashes when anchors are missing (refactor resilience)
- [ ] Completed tours never re-trigger across app restarts
