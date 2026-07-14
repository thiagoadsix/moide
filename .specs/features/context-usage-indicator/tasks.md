# Tasks: Context Usage Indicator

Legend: [x] done · [ ] todo · [P] parallelizable

- [x] **T1 — protocol** (CUI-1, CUI-2)
  `packages/protocol/src/index.ts`: add `usage` optional bag to `SessionInfoSchema`
  (:51); add `ContextIndicatorSettingsSchema` + `contextIndicator` to `AppSettingsSchema`
  (:213) with `.default({enabled:false, fields:[...]})`.
  Done when: `pnpm --filter @moide/protocol typecheck` passes.

- [x] **T2 — adapter contract** (CUI-4)
  `packages/adapters/src/types.ts`: add `parseUsage?(raw): Record<string,string|number>|null`
  to `AgentAdapter`; add `captureUsage?: boolean` to the launch opts type.
  `packages/adapters/src/claude-code.ts`: implement `parseUsage`; in `launch()` return
  `env` and (when `captureUsage && !win32`) push `--settings <json>`.
  Depends on: T1. Done when: adapters typecheck.

- [x] **T3 — daemon settings default** (CUI-2)
  `packages/agent-host/src/settings-manager.ts`: add `contextIndicator` to `DEFAULT_SETTINGS`.
  Depends on: T1.

- [x] **T4 — daemon env + id hoist + status dir** (CUI-3)
  `packages/agent-host/src/config.ts`: add `sessionUsageDir()`.
  `packages/agent-host/src/session-manager.ts`: hoist `randomUUID()` above `adapter.launch()`;
  inject `MOIDE_SESSION_ID` + `MOIDE_STATUS_DIR` via `buildEnv`; pass `captureUsage` from
  settings into launch; unlink `<id>.json` on remove.
  Depends on: T1, T2, T3.

- [x] **T5 — usage watcher** (CUI-5)
  new `packages/agent-host/src/usage-watcher.ts`: watch dir, debounce, read+parse,
  resolve session+adapter, call `parseUsage`, set `usage`, `broadcastAll('session.updated')`.
  Wire into `index.ts` / `SessionManager`.
  Depends on: T4.

- [x] **T6 — settings UI** (CUI-6, CUI-8)
  `apps/desktop/src/components/SettingsPanel.tsx`: enable toggle + field checkboxes →
  `onUpdateSettings({ contextIndicator })`. i18n strings.
  Depends on: T1.

- [x] **T7 — pane usage UI** (CUI-7, CUI-8) — HYBRID (bar + popover)
  New `ui/popover.tsx` (radix wrapper) + `SessionUsageBar.tsx`: lean footer bar
  (fields-filtered) that opens a detailed popover on click. `PaneView.tsx` renders it
  under the terminal, gated by `enabled` + live session + `usage`. `settings.contextIndicator`
  threaded from App.tsx. amber→red near limit. i18n strings. (Replaced the earlier
  inline header badge per user feedback.)
  Depends on: T1.

- [x] **T8 — verify**
  `pnpm typecheck` ✓ (all packages). End-to-end capture proven against a real
  Claude session via a scripted daemon test: `--settings` injected → Claude wrote
  `session-usage/<id>.json` → watcher parsed → `session.updated` broadcast with a
  live `usage` bag whose `ctxUsedPercent` evolved 0→5% after a prompt. Settings
  UI (toggle + field defaults) screenshot-verified in the browser. Not pixel-shot:
  the badge inside a live pane header (surfacing a session in the UI needs the
  full workspace flow) — but the data path + component binding are proven.
