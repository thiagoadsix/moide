import fs from 'node:fs';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  PROTOCOL_VERSION,
  parseClientMessage,
  safeJsonParse,
  type AdapterInfo,
  type ClientMessage,
  type ServerMessage,
} from '@moide/protocol';
import { TRANSCRIPT_TAIL_DEFAULT, TRANSCRIPT_TAIL_MAX } from './lib/config.js';
import { stripTerminalSequences } from './lib/term-scan.js';
import { ProjectError, ProjectManager } from './managers/project-manager.js';
import { SessionError, SessionManager, type Subscriber } from './managers/session-manager.js';
import { SettingsManager } from './managers/settings-manager.js';
import { GateManager } from './managers/gate-manager.js';
import { TeamError, TeamManager } from './managers/team-manager.js';
import { suggestTeam, TeamSuggestError } from './managers/team-suggest.js';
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
  gateManager: GateManager;
}

interface StartedServer {
  port: number;
  close(): void;
  /** Envia uma mensagem a todas as conexões ativas. */
  broadcast: Subscriber;
}

export function startServer(token: string, ctx: () => ServerContext): Promise<StartedServer> {
  return new Promise((resolve, reject) => {
    /** Port 0 = OS-assigned (published in daemon.json). Explicit 127.0.0.1 bind: the daemon NEVER listens on the network. */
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
        gateManager,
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
            gateManager,
            backendId,
            send,
          );
        } catch (err) {
          const requestId = 'requestId' in parsed.data ? parsed.data.requestId : undefined;
          if (
            err instanceof SessionError ||
            err instanceof WorkspaceError ||
            err instanceof ProjectError ||
            err instanceof TeamError ||
            err instanceof TeamSuggestError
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
  gateManager: GateManager,
  backendId: 'pty' | 'tmux',
  send: Subscriber,
): Promise<void> {
  switch (msg.type) {
    case 'session.create': {
      /** Closes a race with a concurrent `workspace.remove`: without this, a "+ New session" click could spawn a PTY into a directory about to vanish — an orphaned, unreachable session. */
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
    /** Absence (pty backend, no transcript yet, dead session) replies
     * `text: ''` — normal, never a typed error (OBS-05). */
    case 'session.transcript': {
      const transcriptPath = manager.transcriptPath(msg.sessionId);
      const maxBytes = Math.min(
        Math.max(msg.maxBytes ?? TRANSCRIPT_TAIL_DEFAULT, 1),
        TRANSCRIPT_TAIL_MAX,
      );
      const tail = transcriptPath
        ? await readFileTail(transcriptPath, maxBytes)
        : { text: '', truncated: false };
      send({
        type: 'session.transcript.result',
        requestId: msg.requestId,
        sessionId: msg.sessionId,
        text: stripTerminalSequences(tail.text),
        truncated: tail.truncated,
      });
      break;
    }
    /** Stripped despite `capture-pane`'s plain output — C0 hygiene (OBS-09). */
    case 'session.preview': {
      const raw = await manager.capturePreview(msg.sessionId);
      send({
        type: 'session.preview.result',
        requestId: msg.requestId,
        sessionId: msg.sessionId,
        text: stripTerminalSequences(raw),
      });
      break;
    }
    /** `ok:false` is benign absence (dead pane, pty that couldn't take the
     * input); an oversized payload throws the typed `payload_too_large`. */
    case 'session.sendText': {
      const ok = await manager.sendText(msg.sessionId, msg.text);
      send({ type: 'session.sendText.result', requestId: msg.requestId, sessionId: msg.sessionId, ok });
      break;
    }
    case 'session.interrupt':
      manager.interrupt(msg.sessionId);
      break;
    /** A member of an `ended` team stays terminal — rejected before the pane is
     * touched; other guards (running, pty) surface from `manager.respawn`. */
    case 'session.respawn': {
      if (teamManager.memberTeamStatus(msg.sessionId) === 'ended') {
        throw new TeamError('team_ended', 'Este team já foi encerrado.');
      }
      const ok = await manager.respawn(msg.sessionId);
      send({ type: 'session.respawn.result', requestId: msg.requestId, sessionId: msg.sessionId, ok });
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
      /** Best-effort auto-pin: a workspace's repo must always show up as a project. Never blocks/fails the reply below. */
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
      /** Surfaces the setup session in the requester's focused pane; on success the agent arrives later via `runSetupSession`'s broadcast `session.created`. */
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
      /** Teams are tmux-only: members must survive the daemon and be addressable detached (`sendKeys` front delivery). Gated per-request, not at boot, so `team.list` still answers under pty. */
      if (backendId !== 'tmux') {
        throw new TeamError(
          'teams_require_tmux',
          'Times exigem o backend tmux — o daemon está rodando com o backend pty.',
        );
      }
      /** No geometry on the wire (members spawn with no pane to measure) — 80x24 matches `reconcile()`'s fallback; the first `session.attach` resizes anyway. */
      const team = await teamManager.create({
        name: msg.name,
        repoPath: msg.repoPath,
        baseBranch: msg.baseBranch,
        workspaceId: msg.workspaceId,
        members: msg.members,
        roleInstructions: msg.roleInstructions,
        globalRoleInstructions: settingsManager.get().roleInstructions,
        cols: 80,
        rows: 24,
      });
      send({ type: 'team.created', requestId: msg.requestId, team });
      break;
    }
    case 'team.list':
      send({ type: 'team.list.result', requestId: msg.requestId, teams: teamManager.list() });
      break;
    case 'team.remove':
      teamManager.remove(msg.teamId);
      break;
    case 'team.broadcast': {
      const delivered = await teamManager.broadcast(msg.teamId, msg.text);
      send({ type: 'team.broadcast.result', requestId: msg.requestId, teamId: msg.teamId, delivered });
      break;
    }
    /** Gates are provider-blind (marker files, not tmux) — no `teams_require_tmux`
     * guard. An unknown team surfaces as `ok:false, reason:'team_not_found'`. */
    case 'team.merge': {
      const result = await gateManager.requestMerge(msg.teamId);
      send({
        type: 'team.merge.result',
        requestId: msg.requestId,
        teamId: msg.teamId,
        ok: result.ok,
        reason: result.ok ? undefined : result.reason,
      });
      break;
    }
    /** Human gate override — fire-and-forget (like `session.interrupt`); the new
     * gate state broadcasts via `team.updated` from inside GateManager. */
    case 'team.gate.force':
      gateManager.forceOpen(msg.teamId, msg.kind, 'user');
      break;
    case 'team.suggest': {
      const suggestion = await suggestTeam({
        repoPath: msg.repoPath,
        context: msg.context,
        locale: msg.locale,
        maxWorkers: settingsManager.get().teamComposition.maxWorkers,
        onProgress: (kind, detail) =>
          send({ type: 'team.suggest.progress', requestId: msg.requestId, kind, detail }),
      });
      send({
        type: 'team.suggestion',
        requestId: msg.requestId,
        workers: suggestion.workers,
        lead: suggestion.lead,
        reviewer: suggestion.reviewer,
        source: suggestion.source,
      });
      break;
    }
    case 'settings.update':
      settingsManager.update(msg.settings);
      break;
  }
}

/** Reads the last `maxBytes` of a file (open → stat → read at offset).
 * Tolerates missing file, short reads and shrink-during-read (rotation
 * truncates to 0): never throws, returns what exists. `truncated` flags that
 * the file was larger than the returned window at stat time. */
async function readFileTail(
  filePath: string,
  maxBytes: number,
): Promise<{ text: string; truncated: boolean }> {
  let handle: fs.promises.FileHandle | undefined;
  try {
    handle = await fs.promises.open(filePath, 'r');
    const { size } = await handle.stat();
    const start = Math.max(0, size - maxBytes);
    const buffer = Buffer.alloc(size - start);
    let filled = 0;
    while (filled < buffer.length) {
      const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, start + filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    return { text: buffer.subarray(0, filled).toString('utf8'), truncated: start > 0 };
  } catch {
    return { text: '', truncated: false };
  } finally {
    await handle?.close().catch(() => {});
  }
}
