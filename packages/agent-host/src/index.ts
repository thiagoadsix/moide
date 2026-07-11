import { randomBytes } from 'node:crypto';
import { builtinAdapters, type AgentAdapter } from '@moide/adapters';
import { PROTOCOL_VERSION, type AdapterInfo } from '@moide/protocol';
import { ptyDriver } from './backends/pty.js';
import { detectTmux, tmuxDriver } from './backends/tmux.js';
import { removeDaemonInfo, writeDaemonInfo } from './config.js';
import { ProjectManager } from './project-manager.js';
import { startServer } from './server.js';
import { SessionManager, type Subscriber } from './session-manager.js';
import { WorkspaceManager } from './workspace-manager.js';

const DAEMON_VERSION = '0.1.0';

async function detectAdapters(adapters: AgentAdapter[]): Promise<AdapterInfo[]> {
  return Promise.all(
    adapters.map(async (adapter) => {
      const detection = await adapter.detect();
      return { id: adapter.id, label: adapter.label, ...detection };
    }),
  );
}

async function main(): Promise<void> {
  // tmux, when available (macOS/Linux/WSL — never Windows, see
  // `detectTmux`), makes sessions survive a daemon crash/restart, at the
  // cost of shelling out to a real `tmux` binary for every session
  // lifecycle op instead of talking to node-pty directly. `pty` remains
  // the universal fallback (and the only option on Windows).
  const driver = (await detectTmux()) ? tmuxDriver : ptyDriver;

  const adapterMap = new Map(builtinAdapters.map((a) => [a.id, a]));
  const adapterInfos = await detectAdapters(builtinAdapters);

  // broadcast é preenchido depois que o servidor sobe (referência mutável).
  let broadcast: Subscriber = () => {};
  const manager = new SessionManager(driver, adapterMap, (msg) => broadcast(msg));
  const workspaceManager = new WorkspaceManager(manager, adapterMap, (msg) => broadcast(msg));
  const projectManager = new ProjectManager(
    (repoPath) => workspaceManager.list().some((w) => w.repoPath === repoPath),
    (msg) => broadcast(msg),
  );

  // Reattach tmux-surviving sessions, then reconcile persisted workspaces
  // against real git state — both before the server starts accepting
  // connections, so the first `hello` already reflects both.
  await manager.reconcile();
  await workspaceManager.init();

  const token = process.env.AGENT_HOST_TOKEN ?? randomBytes(24).toString('base64url');
  const server = await startServer(token, () => ({
    daemonVersion: DAEMON_VERSION,
    backendId: driver.id,
    adapters: adapterInfos,
    manager,
    workspaceManager,
    projectManager,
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

  const shutdown = (signal: string) => {
    console.log(`[agent-host] ${signal} — encerrando sessões...`);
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
