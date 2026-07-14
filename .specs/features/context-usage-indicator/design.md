# Design: Context Usage Indicator

## Data flow
```
claude (moIDE session)
  └─ statusLine command (injected via --settings)
       stdin: {model, context_window{used_percentage,context_window_size,...}, cost{...}, version}
       action: tee > $MOIDE_STATUS_DIR/$MOIDE_SESSION_ID.json   (dumps raw JSON, empty stdout)
                              │
   daemon UsageWatcher (fs.watch $MOIDE_STATUS_DIR, debounced)
       reads <id>.json → session by id → adapter.parseUsage(raw) → usage bag
       session.info.usage = bag ; broadcastAll('session.updated')
                              │
   UI: PaneView header badge  (renders settings.contextIndicator.fields from session.usage)
```

## Why statusLine (not transcript, not hooks)
- The payload already has live `context_window` usage (v2.1.132+) — no transcript
  parsing (internal format, may break).
- statusLine fires repeatedly as context grows → a live indicator. SessionStart
  hook fires once → stale.
- `--settings` overrides only the `statusLine` key for that invocation; the user's
  global settings/MCP/hooks are untouched, and only moIDE-launched claude is affected.

## Correlation
`MOIDE_SESSION_ID` env (= the daemon session id) is injected into the claude
process. The statusLine command writes to `<id>.json`, so the watcher maps
filename stem → session directly. `MOIDE_STATUS_DIR` = `configDir()/session-usage`.

## Adapter boundary (keeps core generic)
- `AgentAdapter` gains optional `parseUsage?(raw: unknown): Record<string,string|number> | null`.
- `LaunchSpec` opts gain `captureUsage?: boolean` (generic flag the daemon sets from
  `settings.contextIndicator.enabled`). The adapter decides *how* to honor it.
- claude-code: `parseUsage` maps `context_window`/`cost`/`model`/`version` → the bag;
  `launch()` adds the `--settings` arg when `captureUsage && platform !== 'win32'`.
- The `UsageWatcher` and `SessionInfo.usage` are fully generic.

## statusLine injection payload
`--settings` value (single argv element, no shell on our side):
```json
{"statusLine":{"type":"command","command":"tee \"$MOIDE_STATUS_DIR/$MOIDE_SESSION_ID.json\" >/dev/null"}}
```
Claude runs the command via a shell → `$VAR` expansion + redirect work (POSIX).
Empty stdout ⇒ blank in-terminal statusline for moIDE sessions (intended: the badge
replaces it).

## Watcher robustness
- Debounce writes (~150ms); statusLine fires often.
- Ignore parse errors (partial writes) — keep last good value.
- On `session.remove`, unlink `<id>.json`.
- Create `session-usage/` on daemon start.

## Settings gating
- Injection happens only when `enabled` at launch time (sessions started while
  disabled won't capture until relaunched — acceptable).
- `fields` is purely UI-side selection of which bag keys to render.

## UI treatment — hybrid (bar + popover)
An inline header badge was tried first and rejected ("ficar inline é muito ruim").
Final: a **lean status bar** pinned under the terminal (always visible, renders the
user's pinned `fields`) that **opens a detailed popover on click** (full labeled
breakdown). Picked from two prototypes (lean bar vs. rich popover) — the hybrid takes
the always-on glanceability of the bar and the depth of the popover.

## Files touched
protocol/src/index.ts · agent-host/src/{settings-manager,session-manager,config}.ts ·
new agent-host/src/usage-watcher.ts · adapters/src/{types,claude-code}.ts ·
desktop/src/components/{SettingsPanel,PaneView}.tsx ·
new desktop/src/components/SessionUsageBar.tsx · new desktop/src/components/ui/popover.tsx ·
desktop/src/i18n/*
