# Feature: Context Usage Indicator

## Summary
Show a per-session usage indicator (context-window %, model, tokens window, time,
lines) as a native badge in the pane header, sourced from the agent itself —
instead of relying on the in-terminal statusline. Opt-in and field-configurable
in Settings. Must stay **adapter-generic**: the core knows only a generic `usage`
bag; how it's produced is each adapter's business (Claude Code implements it via
its `statusLine`; other adapters may fill the same keys or leave it empty).

## Motivation
moIDE only sees raw PTY bytes, so it can't know an agent's internal token counts.
But Claude Code already hands its `statusLine` command a JSON payload that includes
`context_window.used_percentage`, `context_window_size`, `cost.*`, `model`,
`version`. We capture that payload per-session and render it natively.

## Requirements

- **CUI-1** `SessionInfo` gains an optional generic `usage` bag
  (`Record<string, string | number>`), carried on the existing `session.updated`
  message. No Claude-specific typing in the protocol.
- **CUI-2** `AppSettings` gains `contextIndicator: { enabled: boolean; fields: string[] }`,
  `.default({ enabled: false, fields: [...] })` so existing settings files still parse.
  Default **disabled** (user opts in), matching "customizável onde o user possa habilitar".
- **CUI-3** The daemon injects `MOIDE_SESSION_ID` and `MOIDE_STATUS_DIR` into every
  session's env (generic). The session id is hoisted so it's known before launch.
- **CUI-4** The claude-code adapter, when usage capture is requested, injects
  `--settings` with a `statusLine` command that `tee`s the payload JSON to
  `$MOIDE_STATUS_DIR/$MOIDE_SESSION_ID.json` **and pipes the same JSON on to the
  user's own `statusLine.command`** (read best-effort from `~/.claude/settings.json`)
  so their in-terminal statusline keeps rendering — capture without stealing it.
  Exposes `parseUsage(raw)` mapping Claude's JSON → the generic `usage` bag.
  Injection is skipped on Windows and when disabled; the user's global
  `~/.claude` config is never modified (only a per-invocation `--settings`).
- **CUI-5** A generic daemon `UsageWatcher` watches `MOIDE_STATUS_DIR`, maps
  `<id>.json` → session → adapter, calls `adapter.parseUsage`, sets `usage`, and
  broadcasts `session.updated`. Files are cleaned up when a session is removed.
- **CUI-6** Settings UI: an enable toggle + a checkbox list of fields, wired to
  `onUpdateSettings({ contextIndicator })`.
- **CUI-7** Each pane shows a **lean status bar** pinned under the terminal
  (`SessionUsageBar`) rendering only the selected `fields`; **clicking it opens a
  detailed popover** (`ui/popover`) with the full picture (model+version, context
  meter with used/free/window, time/API tiles, lines). Only when `enabled` and the
  session reported `usage`. Context bar/percentage turns amber→red near the limit.
  (Chosen over an inline header badge — "ficar inline é muito ruim". Direction
  picked from 2 prototypes: lean bar B + popover A.)
- **CUI-8** i18n strings (pt-BR + en) for the settings section and badge labels.

## Field keys (generic)
Settings `fields` selects from: `model`, `version`, `ctxBar`, `ctxPercent`,
`ctxFree`, `ctxWindow`, `time`, `apiTime`, `lines`.
Default shown: `['model', 'ctxBar', 'ctxPercent', 'ctxWindow']`.

## Usage bag keys (produced by adapter.parseUsage)
`model` (string), `version` (string), `ctxUsedPercent` (number),
`ctxFreePercent` (number), `ctxWindowSize` (number), `durationMs` (number),
`apiDurationMs` (number), `linesAdded` (number), `linesRemoved` (number).

## Out of scope (v1)
- Windows statusLine injection.
- Non-Claude adapters actually producing usage (contract is ready; no impl yet).
