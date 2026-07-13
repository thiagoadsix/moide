# Tour Engine Design

**Spec**: `.specs/features/tour-engine/spec.md`
**Context**: `.specs/features/tour-engine/context.md` (G1 welcome dialog, G2 settings replay entry, G3 full scope)
**Status**: Draft

---

## Architecture Overview

Engine/content separation: a generic tour engine (provider + overlay, stable) consumes declarative tour definitions (data, grows over time). Targets are located via `data-tour` DOM attributes — never refs or component imports. Completion state lives in `AppSettings` (daemon-persisted `settings.json`, broadcast to all windows).

```mermaid
graph TD
    DEF[tours/definitions.ts<br/>declarative registry] --> PROV[TourProvider<br/>state machine: active tour, step]
    PROV --> OVL[TourOverlay<br/>spotlight + popover]
    OVL -->|querySelector data-tour| DOM[Anchored UI elements<br/>Sidebar / PaneView / SettingsPanel / TitleBar]
    WELCOME[WelcomeDialog<br/>first run] -->|startTour| PROV
    HELP[SettingsPanel 'Ajuda' section<br/>replay list] -->|startTour| PROV
    CTX[useContextualTour hook] -->|offer once| PROV
    PROV -->|complete/skip| APP[App.tsx updateSettings]
    APP -->|settings.update full object| DAEMON[agent-host SettingsManager<br/>settings.json]
    DAEMON -->|settings.updated broadcast| APP
```

---

## Code Reuse Analysis

### Existing Components to Leverage

| Component | Location | How to Use |
| --------- | -------- | ---------- |
| Provider pattern | `apps/desktop/src/theme/TerminalPrefsProvider.tsx` | Mimic structure: createContext(null) + provider + hook that throws outside provider |
| shadcn Dialog (Radix) | `apps/desktop/src/components/ui/dialog.tsx` | WelcomeDialog reuses it verbatim |
| Settings flow | `App.tsx:421` `updateSettings(patch)` | Tour completion persists through the existing patch path — no new message types |
| SettingsPanel section system | `SettingsPanel.tsx:40,117` (`BuiltinSection`) | Add `'help'` builtin section for replay list |
| I18nProvider / locale | `main.tsx` provider chain, General settings | Tour copy registered as i18n strings (pt-BR default), not hardcoded literals |
| `cn()` + Tailwind v4 | `lib/utils.ts`, `styles.css` | All overlay styling |
| Zod protocol schemas | `packages/protocol/src/index.ts:179` | Extend `AppSettingsSchema` with `onboarding` |
| Daemon settings persistence | `packages/agent-host/src/settings-manager.ts` | Extend `DEFAULT_SETTINGS` with `onboarding: { completedTours: {} }`; shallow merge already handles old `settings.json` |

### Integration Points

| System | Integration Method |
| ------ | ------------------ |
| WS protocol | No new message types. `settings.update` / `settings.updated` carry the new `onboarding` field inside `AppSettings` |
| Daemon | Only `DEFAULT_SETTINGS` gains a field; `SettingsManager` logic unchanged |
| Multi-window/instance | `settings.updated` broadcast keeps completion state in sync automatically |

---

## Components

### 1. Tour types + registry (content)

- **Purpose**: Declarative tour definitions — the only place touched when adding/altering tutorial content.
- **Location**: `apps/desktop/src/tours/types.ts`, `apps/desktop/src/tours/definitions.ts`
- **Interfaces**:
  ```typescript
  interface TourStep {
    target: string;            // data-tour value, e.g. 'sidebar.new-workspace'
    titleKey: string;          // i18n key
    bodyKey: string;           // i18n key
    placement?: 'top' | 'bottom' | 'left' | 'right' | 'auto';
    before?: (ctx: TourActions) => void | Promise<void>;  // e.g. open settings panel
  }
  interface TourDefinition {
    id: string;                // 'onboarding' | 'settings' | ...
    version: number;           // bump to re-offer after big changes
    nameKey: string;           // shown in replay list
    descriptionKey: string;
    steps: TourStep[];
  }
  export const tours: TourDefinition[]
  ```
- **Dependencies**: none (pure data + i18n keys).
- **Reuses**: i18n string tables.

### 2. TourProvider (engine state)

- **Purpose**: Single state machine — which tour is active, which step; exposes start/next/prev/skip; resolves `before` actions; reports completion.
- **Location**: `apps/desktop/src/tours/TourProvider.tsx`
- **Interfaces**:
  ```typescript
  // Provider props (mounted in App.tsx, inside existing provider stack ~:436,
  // because it needs settings state which lives in App, not main.tsx)
  interface TourProviderProps {
    completedTours: Record<string, number>;   // from settings.onboarding
    onComplete(tourId: string, version: number): void;  // App persists via updateSettings
    actions: TourActions;                     // app-level callbacks steps may need (openSettings, ...)
    children: ReactNode;
  }
  // Hook
  useTour(): {
    activeTour: TourDefinition | null;
    stepIndex: number;
    start(tourId: string): void;
    next(): void; prev(): void; skip(): void;
    isCompleted(tourId: string): boolean;     // persisted version >= definition version
  }
  ```
- **Dependencies**: definitions registry; App-provided persistence callback.
- **Reuses**: TerminalPrefsProvider structure.
- **Rules enforced here**: one tour at a time; `skip`/finishing both call `onComplete`; step advance checks target presence — missing target auto-skips step (TOUR-01 AC5); all targets missing ends tour as completed (edge case).

### 3. TourOverlay (rendering)

- **Purpose**: Renders spotlight cutout over the active step's target + popover with title/body/counter/Próximo/Anterior/Pular. Hand-rolled, no new deps.
- **Location**: `apps/desktop/src/tours/TourOverlay.tsx`
- **Interfaces**: none public — reads `useTour()`, renders `null` when no active tour. Mounted once in `App.tsx`.
- **Mechanics**:
  - Target lookup: `document.querySelector('[data-tour="..."]')`.
  - Spotlight: fixed-position div over target rect with `box-shadow: 0 0 0 100vmax rgba(0,0,0,.5)` + border-radius (single-element cutout; simpler than SVG mask).
  - Popover: fixed-position, side per `placement` with viewport clamping (~50 lines manual math; Radix Popover needs a trigger element so manual is simpler here).
  - Tracking: reposition on `resize`/`scroll` (capture) + 200 ms interval fallback for layout shifts (spec edge case).
  - Escape key = skip (TOUR-01 AC4). Overlay blocks pointer events except on popover controls.
- **Dependencies**: TourProvider, i18n hook, `cn()`.

### 4. WelcomeDialog (G1)

- **Purpose**: First-run card: "Fazer um tour pelo app?" → [Começar tour] starts onboarding; [Pular] completes it without running.
- **Location**: `apps/desktop/src/tours/WelcomeDialog.tsx`
- **Trigger**: rendered by App when settings are loaded (post-`hello`) AND `!isCompleted('onboarding')` AND no tour active. Guarded to show once per app run (ref), so reconnects don't reopen it.
- **Reuses**: `components/ui/dialog.tsx` (shadcn), i18n.

### 5. Replay section (G2)

- **Purpose**: "Ajuda" section in SettingsPanel listing all registered tours with name/description + "Rever tour" button.
- **Location**: extend `SettingsPanel.tsx` — add `'help'` to `BuiltinSection`, new `HelpSection` component.
- **Behavior**: clicking start closes nothing — tour may run over the settings panel; onboarding steps whose `before` needs the panel closed handle it via `actions`.
- **Reuses**: existing section nav + `useTour()`.

### 6. useContextualTour hook (TOUR-05)

- **Purpose**: One-line opt-in for feature areas: `useContextualTour('panes')` inside the area's component — on first mount where tour not completed and no tour active, starts (or offers) the mini-tour once.
- **Location**: `apps/desktop/src/tours/useContextualTour.ts`
- **Rules**: onboarding wins on collision (hook no-ops if any tour active or welcome dialog pending); dismissal marks completed (spec TOUR-05 AC2).

### 7. Protocol + daemon extension (TOUR-02)

- **Location**: `packages/protocol/src/index.ts` (schema), `packages/agent-host/src/settings-manager.ts` (`DEFAULT_SETTINGS`), `App.tsx:97` (initial state).
- **Data model**: see below. No new message types.

### 8. Anchors (content, cross-cutting)

- `data-tour` attributes added to: Sidebar new-workspace trigger (~`Sidebar.tsx:1051-1189`), session list rows region, adapter picker, settings gear (`Sidebar.tsx:1207`), PaneView split/new-session buttons (`PaneView.tsx:127,141,311`), SettingsPanel section nav items, TitleBar sidebar toggle.
- Convention: `area.element` dot-notation (`sidebar.new-workspace`, `settings.section-git`). No existing `data-tour` usage — new, collision-free.

---

## Data Models

```typescript
// packages/protocol/src/index.ts — extends AppSettingsSchema
export const OnboardingSettingsSchema = z.object({
  // tour id -> highest definition version the user completed/skipped
  completedTours: z.record(z.string(), z.number()),
});

export const AppSettingsSchema = z.object({
  git: GitSettingsSchema,
  adapterLaunchOptions: z.record(z.string(), AdapterLaunchOptionsSchema),
  onboarding: OnboardingSettingsSchema,   // new
});
```

Daemon `DEFAULT_SETTINGS` gains `onboarding: { completedTours: {} }`. Existing `settings.json` files lack the key — `SettingsManager`'s shallow merge over defaults fills it. UI initial `useState` at `App.tsx:97` gains the same default.

**Note**: schema is adapter-generic and agent-agnostic (tours are about the app shell, not any specific agent) — consistent with the multi-provider constraint.

---

## Error Handling Strategy

| Error Scenario | Handling | User Impact |
| -------------- | -------- | ----------- |
| Step target missing from DOM (after `before` ran) | Auto-advance to next step; log `console.warn` in dev | Step silently skipped |
| All steps' targets missing | End tour, mark completed | Tour ends quietly; no retrigger loop |
| `before` action throws | Catch, treat step as missing-target | Step skipped |
| WS disconnected when tour completes | App keeps local `settings` state; on reconnect `hello` delivers server settings — App reconciles: if local `completedTours` has entries the server copy lacks, re-send `settings.update` once | Completion survives reconnects; worst case (app killed while offline) tour re-offered — acceptable |
| Persisted tour id unknown to registry | Ignored by `isCompleted` lookups | None |
| Welcome dialog + contextual tour collide | Onboarding/welcome wins; contextual hook no-ops | One tour at a time |

---

## Tech Decisions (non-obvious only)

| Decision | Choice | Rationale |
| -------- | ------ | --------- |
| Engine: own vs driver.js | Own (~250 lines provider+overlay) | Locked in context.md; no blocker found; avoids dep churn, full control over Tailwind/theme integration |
| Spotlight technique | Single div + giant `box-shadow` cutout | One element, no SVG mask bookkeeping, rounded corners free |
| Popover positioning | Manual rect math + viewport clamp | Radix Popover requires a trigger element; targets are arbitrary DOM nodes |
| Tour copy | i18n keys via existing I18nProvider (pt-BR strings) | App already has locale setting; hardcoding pt-BR literals in definitions would fight existing i18n |
| Persistence transport | Reuse `settings.update` full-object flow | Zero protocol/daemon logic changes beyond one schema field |
| TourProvider mount point | Inside App.tsx (not main.tsx chain) | Needs `settings` state + `updateSettings`, both owned by App |
| First-run signal | `settings.onboarding.completedTours.onboarding` absence | Daemon-persisted → consistent across windows; no new localStorage key |
