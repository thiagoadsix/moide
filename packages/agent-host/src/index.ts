import { randomBytes } from 'node:crypto';
import { builtinAdapters, type AgentAdapter } from '@moide/adapters';
import { PROTOCOL_VERSION, type AdapterInfo, type AdapterLaunchOptions } from '@moide/protocol';
import { ptyDriver } from './backends/pty.js';
import { detectTmux, tmuxDriver } from './backends/tmux.js';
import type { SessionBackendDriver } from './backends/types.js';
import { ensureTmuxConfig, removeDaemonInfo, writeDaemonInfo } from './lib/config.js';
import { GateManager } from './managers/gate-manager.js';
import { ProjectManager } from './managers/project-manager.js';
import { startServer } from './server.js';
import { SessionManager, type Subscriber } from './managers/session-manager.js';
import { SettingsManager } from './managers/settings-manager.js';
import { startExitWatcher } from './watchers/exit-watcher.js';
import { startTranscriptWatcher } from './watchers/transcript-watcher.js';
import { startUsageWatcher } from './watchers/usage-watcher.js';
import { TeamManager } from './managers/team-manager.js';
import { WorkspaceManager } from './managers/workspace-manager.js';

const DAEMON_VERSION = '0.1.0';
/** How often the auto-sync timer wakes up to check whether a sweep is due —
 * NOT the sync cadence itself (that's `Settings.git.autoSyncIntervalMinutes`,
 * user-configurable). A short, fixed tick keeps the "did settings just turn
 * this on/change the interval" check cheap and immediate, without needing to
 * reschedule a timer whenever settings change. */
const AUTO_SYNC_TICK_MS = 60_000;

async function detectAdapters(adapters: AgentAdapter[]): Promise<AdapterInfo[]> {
  return Promise.all(
    adapters.map(async (adapter) => {
      const detection = await adapter.detect();
      return {
        id: adapter.id,
        label: adapter.label,
        ...detection,
        settingsFields: adapter.settingsFields ?? [],
        docsUrl: adapter.docsUrl ?? null,
      };
    }),
  );
}

async function main(): Promise<void> {
  const adapterMap = new Map(builtinAdapters.map((a) => [a.id, a]));
  const adapterInfos = await detectAdapters(builtinAdapters);

  /** Filled after the server starts (mutable reference). */
  let broadcast: Subscriber = () => {};
  /** Built *before* driver selection: `backendPreference` decides whether tmux
   * is even probed below. Its `broadcast` closure resolves lazily to the real
   * function set after the server starts. */
  const settingsManager = new SettingsManager((msg) => broadcast(msg));

  /** tmux, when available (macOS/Linux/WSL — never Windows, see `detectTmux`),
   * makes sessions survive a daemon crash/restart; `pty` is the universal
   * fallback. `backendPreference:'pty'` skips the probe entirely and only takes
   * effect on the next daemon start. The daemon-owned tmux config is written
   * before probing — the probe (and every later call) passes `-f <conf>`, and
   * tmux errors on a missing config file. */
  let driver: SessionBackendDriver;
  if (settingsManager.get().backendPreference === 'pty') {
    driver = ptyDriver;
  } else {
    ensureTmuxConfig();
    driver = (await detectTmux()) ? tmuxDriver : ptyDriver;
  }
  const getAdapterLaunchOptions = (adapterId: string): AdapterLaunchOptions =>
    settingsManager.get().adapterLaunchOptions[adapterId] ?? { options: {}, extraArgs: [] };
  const manager = new SessionManager(
    driver,
    adapterMap,
    (msg) => broadcast(msg),
    getAdapterLaunchOptions,
    () => settingsManager.get().contextIndicator.enabled,
    () => settingsManager.get().sessionHistory.enabled,
  );
  /** Referenced by two of `workspaceManager`'s callbacks below but constructed
   * after it — the callbacks only run at request time, long after both exist,
   * so the forward reference is safe. */
  let projectManager: ProjectManager;
  const workspaceManager = new WorkspaceManager(
    manager,
    adapterMap,
    (msg) => broadcast(msg),
    () => settingsManager.get().git,
    () => settingsManager.get().worktreeSetup,
    (repoPath) => projectManager.getSetup(repoPath),
    (repoPath) => settingsManager.isRepoTrusted(repoPath),
    (repoPath) => settingsManager.trustRepo(repoPath),
  );
  projectManager = new ProjectManager(
    (repoPath) => workspaceManager.list().some((w) => w.repoPath === repoPath),
    (msg) => broadcast(msg),
  );
  /** Gets the SAME `driver` instance the SessionManager holds — TeamManager
   * uses it only for detached `sendKeys` (front-text delivery); every other
   * session operation stays behind the SessionManager. */
  const teamManager = new TeamManager(manager, workspaceManager, (msg) => broadcast(msg), driver);

  /** Owns the coordination-gate state machine for every team. Provider-blind
   * (marker files under `<worktree>/.moide/gates/`, not tmux). Wired to the
   * team lifecycle so a gate set is built on `create` and disposed on `remove`. */
  const gateManager = new GateManager(teamManager, manager, workspaceManager, (msg) => broadcast(msg));
  teamManager.onTeamLifecycle = (team, event) =>
    event === 'created' ? gateManager.registerTeam(team) : gateManager.dispose(team.id);

  /** Order matters: sessions reattach first, teams regroup against the
   * reconciled session map, then gates rebuild from disk against those teams,
   * then workspaces reconcile against real git state — all before the server
   * accepts connections, so the first `hello` already reflects them. */
  await manager.reconcile();
  teamManager.reconcile();
  gateManager.reconcile();
  await workspaceManager.init();

  /** Bridges each session's usage status-file → the session's `usage` bag.
   * Generic: the watcher forwards raw JSON, the session adapter parses it. */
  const stopUsageWatcher = startUsageWatcher((sessionId, raw) => manager.applyUsage(sessionId, raw));

  /** Bridges the tmux `pane-died` hook's exit files → real per-session exit
   * codes; started after `reconcile()` so boot-time leftover files are handled
   * there first, not raced by a live event. No-op disposer under pty. */
  const stopExitWatcher =
    driver.id === 'tmux'
      ? startExitWatcher((name, code) => {
          manager.applyBackendExit(name, code);
          /** A member's exit also fails its outstanding gate slots. Map the
           * backend name → session id → owning team; a non-member exit no-ops. */
          const sessionId = manager.sessionIdByBackendName(name);
          if (!sessionId) return;
          const team = teamManager.list().find((t) => t.members.some((m) => m.sessionId === sessionId));
          if (team) gateManager.onMemberExit(team.id, sessionId, code);
        })
      : () => {};

  /** Bridges transcript file growth → the activity engine (OBS-02); started
   * after `reconcile()` — which seeds `lastOutputAt` from transcript mtimes —
   * so boot stat races can't double-fire. No-op disposer under pty. */
  const stopTranscriptWatcher =
    driver.id === 'tmux'
      ? startTranscriptWatcher((name, appended, at) => manager.applyTranscriptActivity(name, appended, at))
      : () => {};

  const token = process.env.AGENT_HOST_TOKEN ?? randomBytes(24).toString('base64url');
  const server = await startServer(token, () => ({
    daemonVersion: DAEMON_VERSION,
    backendId: driver.id,
    adapters: adapterInfos,
    manager,
    workspaceManager,
    projectManager,
    settingsManager,
    teamManager,
    gateManager,
  }));
  broadcast = server.broadcast;

  const infoFile = writeDaemonInfo({
    port: server.port,
    token,
    pid: process.pid,
    protocolVersion: PROTOCOL_VERSION,
    startedAt: Date.now(),
  });

  console.log(`[agent-host] v${DAEMON_VERSION} · ws://127.0.0.1:${server.port}`);
  console.log(`[agent-host] backend=${driver.id} · info=${infoFile}`);
  for (const adapter of adapterInfos) {
    console.log(
      `[agent-host] adapter ${adapter.id}: ${
        adapter.available ? `ok${adapter.version ? ` (${adapter.version})` : ''}` : 'indisponível'
      }`,
    );
  }

  /** Auto-sync sweep: fires at most once per configured interval, checked on a
   * fixed short tick (see `AUTO_SYNC_TICK_MS`) — simplest way to react to the
   * interval changing in Settings without cross-module event wiring. */
  let lastAutoSyncAt = 0;
  const autoSyncTimer = setInterval(() => {
    const minutes = settingsManager.get().git.autoSyncIntervalMinutes;
    if (!minutes) return;
    const dueAt = lastAutoSyncAt + minutes * 60_000;
    if (Date.now() < dueAt) return;
    lastAutoSyncAt = Date.now();
    workspaceManager.autoSyncAll().catch((err) => console.error('[agent-host] auto-sync sweep failed:', err));
  }, AUTO_SYNC_TICK_MS);

  /** Periodic stuck-gate sweep — inert unless a gate carries a `timeoutMs > 0`
   * (none do today), so it's a cheap no-op timer. `unref()` so it never keeps
   * the daemon alive on its own. */
  const stuckGateTimer = setInterval(() => gateManager.tickStuck(Date.now()), 5000).unref();

  const shutdown = (signal: string) => {
    console.log(`[agent-host] ${signal} — encerrando sessões...`);
    clearInterval(autoSyncTimer);
    clearInterval(stuckGateTimer);
    stopUsageWatcher();
    stopExitWatcher();
    stopTranscriptWatcher();
    gateManager.disposeAll();
    manager.disposeAll();
    server.close();
    removeDaemonInfo();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('exit', () => removeDaemonInfo());
}

main().catch((err) => {
  console.error('[agent-host] falha fatal:', err);
  process.exit(1);
});
