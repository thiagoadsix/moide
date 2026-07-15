import { WebSocketServer, type WebSocket } from 'ws';
import {
  PROTOCOL_VERSION,
  parseClientMessage,
  safeJsonParse,
  type AdapterInfo,
  type ClientMessage,
  type ServerMessage,
} from '@moide/protocol';
import { ProjectError, ProjectManager } from './managers/project-manager.js';
import { SessionError, SessionManager, type Subscriber } from './managers/session-manager.js';
import { SettingsManager } from './managers/settings-manager.js';
import { TeamError, TeamManager } from './managers/team-manager.js';
import { WorkspaceError, WorkspaceManager } from './managers/workspace-manager.js';

export interface ServerContext {
  daemonVersion: string;
  backendId: 'pty' | 'tmux';
  adapters: AdapterInfo[];
  manager: SessionManager;
  workspaceManager: WorkspaceManager;
  projectManager: ProjectManager;
  settingsManager: SettingsManager;
  teamManager: TeamManager;
}

interface StartedServer {
  port: number;
  close(): void;
  /** Envia uma mensagem a todas as conexões ativas. */
  broadcast: Subscriber;
}

export function startServer(token: string, ctx: () => ServerContext): Promise<StartedServer> {
  return new Promise((resolve, reject) => {
    // Porta 0 = o SO escolhe uma porta livre; publicamos no daemon.json.
    // Bind explícito em 127.0.0.1: o daemon NUNCA escuta na rede.
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    const clients = new Set<WebSocket>();

    wss.on('error', reject);

    wss.on('listening', () => {
      const address = wss.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('não foi possível determinar a porta do servidor'));
        return;
      }
      resolve({
        port: address.port,
        close: () => wss.close(),
        broadcast: (msg) => {
          const frame = JSON.stringify(msg);
          for (const client of clients) {
            if (client.readyState === client.OPEN) client.send(frame);
          }
        },
      });
    });

    wss.on('connection', (ws, req) => {
      const url = new URL(req.url ?? '/', 'ws://127.0.0.1');
      if (url.searchParams.get('token') !== token) {
        ws.close(4001, 'unauthorized');
        return;
      }

      clients.add(ws);
      const {
        daemonVersion,
        backendId,
        adapters,
        manager,
        workspaceManager,
        projectManager,
        settingsManager,
        teamManager,
      } = ctx();

      const send = (msg: ServerMessage) => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
      };

      send({
        type: 'hello',
        protocolVersion: PROTOCOL_VERSION,
        daemonVersion,
        backend: backendId,
        adapters,
        sessions: manager.list(),
        // Cached status — the client follows up with `workspace.list` for a
        // freshly-recomputed read instead of blocking the handshake on it.
        workspaces: workspaceManager.list(),
        projects: projectManager.list(),
        settings: settingsManager.get(),
      });

      ws.on('message', async (raw) => {
        const parsed = parseClientMessage(safeJsonParse(raw.toString()));
        if (!parsed.success) {
          send({ type: 'error', code: 'bad_message', message: 'Mensagem inválida.' });
          return;
        }
        try {
          await handle(
            parsed.data,
            manager,
            workspaceManager,
            projectManager,
            settingsManager,
            teamManager,
            backendId,
            send,
          );
        } catch (err) {
          const requestId = 'requestId' in parsed.data ? parsed.data.requestId : undefined;
          if (
            err instanceof SessionError ||
            err instanceof WorkspaceError ||
            err instanceof ProjectError ||
            err instanceof TeamError
          ) {
            const params = err instanceof WorkspaceError || err instanceof TeamError ? err.params : undefined;
            send({ type: 'error', requestId, code: err.code, message: err.message, params });
          } else {
            send({
              type: 'error',
              requestId,
              code: 'internal',
              message: err instanceof Error ? err.message : 'Erro interno do daemon.',
            });
          }
        }
      });

      ws.on('close', () => {
        clients.delete(ws);
        manager.detachEverywhere(send);
      });
    });
  });
}

async function handle(
  msg: ClientMessage,
  manager: SessionManager,
  workspaceManager: WorkspaceManager,
  projectManager: ProjectManager,
  settingsManager: SettingsManager,
  teamManager: TeamManager,
  backendId: 'pty' | 'tmux',
  send: Subscriber,
): Promise<void> {
  switch (msg.type) {
    case 'session.create': {
      // Closes a race with a concurrent `workspace.remove`: without this, a
      // "+ New session" click could land between that removal's session
      // snapshot and the actual `git worktree remove`, spawning a PTY into
      // a directory that's about to vanish — an orphaned, unreachable
      // session (nothing in the UI lists sessions that match no workspace).
      if (msg.cwd && workspaceManager.isRemoving(msg.cwd)) {
        throw new SessionError('workspace_removing', 'This workspace is being removed.');
      }
      const session = await manager.create({
        adapterId: msg.adapterId,
        cwd: msg.cwd,
        name: msg.name,
        cols: msg.cols,
        rows: msg.rows,
      });
      send({ type: 'session.created', requestId: msg.requestId, session });
      break;
    }
    case 'session.list':
      send({ type: 'session.list.result', requestId: msg.requestId, sessions: manager.list() });
      break;
    case 'session.attach': {
      const backlog = manager.attach(msg.sessionId, send, msg.cols, msg.rows);
      send({ type: 'session.replay', sessionId: msg.sessionId, data: backlog });
      break;
    }
    case 'session.detach':
      manager.detach(msg.sessionId, send);
      break;
    case 'session.input':
      manager.input(msg.sessionId, msg.data);
      break;
    case 'session.resize':
      manager.resize(msg.sessionId, msg.cols, msg.rows);
      break;
    case 'session.kill':
      manager.kill(msg.sessionId);
      break;
    case 'session.remove':
      manager.remove(msg.sessionId);
      break;
    case 'session.rename':
      manager.rename(msg.sessionId, msg.title);
      break;
    case 'session.dropFile': {
      const filePath = await manager.dropFile(msg.sessionId, msg.name, msg.dataBase64);
      send({ type: 'session.dropFile.result', requestId: msg.requestId, path: filePath });
      break;
    }
    case 'workspace.create': {
      const { workspace, session } = await workspaceManager.create({
        repoPath: msg.repoPath,
        branch: msg.branch,
        baseBranch: msg.baseBranch,
        parentWorkspaceId: msg.parentWorkspaceId,
        adapterId: msg.adapterId,
        name: msg.name,
        trustRepoSetup: msg.trustRepoSetup,
        cols: msg.cols,
        rows: msg.rows,
      });
      // Best-effort: a repo that isn't pinned yet gets auto-pinned the
      // first time a workspace is created against it, so it's never
      // possible to have a workspace whose repo doesn't show up as a
      // project. Never blocks/fails the reply below.
      projectManager.ensure(workspace.repoPath);
      send({ type: 'workspace.created', requestId: msg.requestId, workspace, session });
      break;
    }
    case 'workspace.list': {
      const workspaces = await workspaceManager.refreshAll();
      send({ type: 'workspace.list.result', requestId: msg.requestId, workspaces });
      break;
    }
    case 'workspace.branches': {
      const branches = await workspaceManager.listBranches(msg.repoPath);
      send({ type: 'workspace.branches.result', requestId: msg.requestId, branches });
      break;
    }
    case 'setup.resolve': {
      const { scripts, hasUntrustedCommitted } = workspaceManager.previewSetup(msg.repoPath);
      send({ type: 'setup.resolved', requestId: msg.requestId, scripts, hasUntrustedCommitted });
      break;
    }
    case 'workspace.runSetup': {
      const session = await workspaceManager.runSetup(msg.workspaceId, msg.cols, msg.rows);
      // Surfaces the setup session in the requester's focused pane, same as a
      // plain `session.create`; the agent (on success) arrives later via the
      // broadcast `session.created` from `runSetupSession`.
      send({ type: 'session.created', requestId: msg.requestId, session });
      break;
    }
    case 'workspace.initRepo': {
      await workspaceManager.initRepo(msg.repoPath);
      send({ type: 'workspace.initRepo.result', requestId: msg.requestId, repoPath: msg.repoPath });
      break;
    }
    case 'workspace.sync': {
      const result = await workspaceManager.sync(msg.workspaceId);
      send({ type: 'workspace.sync.result', requestId: msg.requestId, workspaceId: msg.workspaceId, ...result });
      break;
    }
    case 'workspace.remove':
      await workspaceManager.remove(msg.workspaceId);
      break;
    case 'project.add': {
      const project = projectManager.add(msg.repoPath);
      send({ type: 'project.added', requestId: msg.requestId, project });
      break;
    }
    case 'project.remove':
      projectManager.remove(msg.projectId);
      break;
    case 'project.setSetup':
      projectManager.setSetup(msg.projectId, msg.scripts);
      break;
    case 'team.create': {
      // Teams are tmux-only (spec TEAM-09): members must survive the daemon
      // and be addressable detached (`sendKeys` front delivery) — pty offers
      // neither. Gated per-request rather than at boot so `team.list` below
      // still answers under pty (teams from a previous tmux run must list).
      if (backendId !== 'tmux') {
        throw new TeamError(
          'teams_require_tmux',
          'Times exigem o backend tmux — o daemon está rodando com o backend pty.',
        );
      }
      // The wire message carries no geometry (members spawn with no pane to
      // measure); 80x24 is the same fallback `reconcile()` uses, and the
      // first `session.attach` resizes to the client's real pane anyway.
      const team = await teamManager.create({
        name: msg.name,
        repoPath: msg.repoPath,
        baseBranch: msg.baseBranch,
        members: msg.members,
        cols: 80,
        rows: 24,
      });
      send({ type: 'team.created', requestId: msg.requestId, team });
      break;
    }
    case 'team.list':
      send({ type: 'team.list.result', requestId: msg.requestId, teams: teamManager.list() });
      break;
    case 'settings.update':
      settingsManager.update(msg.settings);
      break;
  }
}
