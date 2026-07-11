import { useEffect, useMemo, useRef, useState } from 'react';
import {
  APP_DIR_NAME,
  type AdapterInfo,
  type ProjectInfo,
  type SessionInfo,
  type WorkspaceInfo,
} from '@moide/protocol';
import {
  Sidebar,
  type CreateWorkspaceOpts,
  type CreateWorkspaceResult,
} from './components/Sidebar';
import { TerminalView } from './components/Terminal';
import { TitleBar } from './components/TitleBar';
import { DaemonClient, isTauriEnv, type ConnState } from './lib/daemon';
import { useI18n } from './i18n/I18nProvider';

const COLLAPSED_STORAGE_KEY = `${APP_DIR_NAME}.sidebarCollapsed`;

export default function App() {
  const client = useMemo(() => new DaemonClient(), []);
  /** Resolves the promise `createWorkspace()` returned for a given
   * requestId once the daemon actually replies (success or error) — the
   * create-workspace form waits on this instead of closing/clearing
   * optimistically the moment the WS message is sent. */
  const pendingCreates = useRef(new Map<string, (result: CreateWorkspaceResult) => void>());
  const { t } = useI18n();

  const [connState, setConnState] = useState<ConnState>('connecting');
  const [adapters, setAdapters] = useState<AdapterInfo[]>([]);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [workspaces, setWorkspaces] = useState<WorkspaceInfo[]>([]);
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);
  const [lastErrorCode, setLastErrorCode] = useState<string | null>(null);
  const [branches, setBranches] = useState<string[]>([]);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => localStorage.getItem(COLLAPSED_STORAGE_KEY) === '1',
  );

  useEffect(() => {
    localStorage.setItem(COLLAPSED_STORAGE_KEY, sidebarCollapsed ? '1' : '0');
  }, [sidebarCollapsed]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setSidebarCollapsed((c) => !c);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const refreshWorkspaces = () => {
    client.send({ type: 'workspace.list', requestId: crypto.randomUUID() });
  };

  useEffect(() => {
    const offState = client.onState(setConnState);
    const offMessage = client.onMessage((msg) => {
      switch (msg.type) {
        case 'hello':
          setAdapters(msg.adapters);
          setSessions(msg.sessions);
          setWorkspaces(msg.workspaces);
          setProjects(msg.projects);
          refreshWorkspaces();
          break;
        case 'session.updated':
          setSessions((prev) => prev.map((s) => (s.id === msg.session.id ? msg.session : s)));
          break;
        case 'session.exit':
          setSessions((prev) =>
            prev.map((s) =>
              s.id === msg.sessionId ? { ...s, status: 'exited', exitCode: msg.exitCode } : s,
            ),
          );
          break;
        case 'session.removed':
          setSessions((prev) => prev.filter((s) => s.id !== msg.sessionId));
          setSelectedId((cur) => (cur === msg.sessionId ? null : cur));
          break;
        case 'workspace.created': {
          setWorkspaces((prev) => [...prev, msg.workspace]);
          setSessions((prev) => [...prev, msg.session]);
          setSelectedId(msg.session.id);
          const resolve = pendingCreates.current.get(msg.requestId);
          if (resolve) {
            pendingCreates.current.delete(msg.requestId);
            resolve({ ok: true });
          }
          break;
        }
        case 'session.created':
          setSessions((prev) => [...prev, msg.session]);
          setSelectedId(msg.session.id);
          break;
        case 'workspace.updated':
          setWorkspaces((prev) =>
            prev.map((w) => (w.id === msg.workspace.id ? msg.workspace : w)),
          );
          break;
        case 'workspace.removed':
          setWorkspaces((prev) => prev.filter((w) => w.id !== msg.workspaceId));
          break;
        case 'workspace.list.result':
          setWorkspaces(msg.workspaces);
          break;
        case 'workspace.branches.result':
          setBranches(msg.branches);
          break;
        case 'workspace.initRepo.result':
          setLastError(null);
          setLastErrorCode(null);
          break;
        case 'workspace.sync.result':
          if (!msg.ok) {
            setLastError(t('workspace.sync.conflict', { count: msg.conflicts.length }));
          }
          break;
        case 'project.added':
          setProjects((prev) => (prev.some((p) => p.id === msg.project.id) ? prev : [...prev, msg.project]));
          break;
        case 'project.removed':
          setProjects((prev) => prev.filter((p) => p.id !== msg.projectId));
          break;
        case 'error': {
          setLastError(msg.message);
          setLastErrorCode(msg.code);
          const resolve = msg.requestId ? pendingCreates.current.get(msg.requestId) : undefined;
          if (resolve && msg.requestId) {
            pendingCreates.current.delete(msg.requestId);
            resolve({ ok: false, code: msg.code, message: msg.message });
          }
          break;
        }
      }
    });
    client.start();
    return () => {
      offState();
      offMessage();
      client.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  // Erros somem sozinhos depois de alguns segundos — exceto not_a_repo, that
  // one waits for the user to act on the "initialize it?" prompt instead.
  useEffect(() => {
    if (!lastError || lastErrorCode === 'not_a_repo') return;
    const timer = setTimeout(() => {
      setLastError(null);
      setLastErrorCode(null);
    }, 6000);
    return () => clearTimeout(timer);
  }, [lastError, lastErrorCode]);

  const selectSession = (sessionId: string) => {
    setSelectedId(sessionId);
    refreshWorkspaces();
  };

  const createWorkspace = (opts: CreateWorkspaceOpts): Promise<CreateWorkspaceResult> => {
    const requestId = crypto.randomUUID();
    const promise = new Promise<CreateWorkspaceResult>((resolve) => {
      pendingCreates.current.set(requestId, resolve);
    });
    client.send({
      type: 'workspace.create',
      requestId,
      repoPath: opts.repoPath,
      branch: opts.branch,
      baseBranch: opts.baseBranch || undefined,
      parentWorkspaceId: opts.parentWorkspaceId,
      adapterId: opts.adapterId,
      cols: 80,
      rows: 24,
    });
    return promise;
  };

  /** Adds a session to an existing workspace — just the plain, generic
   * `session.create` message pointed at that workspace's worktree; a
   * workspace can have any number of these at once. */
  const createSession = (cwd: string, adapterId: string) => {
    client.send({
      type: 'session.create',
      requestId: crypto.randomUUID(),
      adapterId,
      cwd,
      cols: 80,
      rows: 24,
    });
  };

  const killSession = (sessionId: string) => {
    client.send({ type: 'session.kill', sessionId });
  };

  const removeSession = (sessionId: string) => {
    client.send({ type: 'session.remove', sessionId });
  };

  const addProject = (repoPath: string) => {
    client.send({ type: 'project.add', requestId: crypto.randomUUID(), repoPath });
  };

  const removeProject = (projectId: string) => {
    client.send({ type: 'project.remove', projectId });
  };

  const fetchBranches = (repoPath: string) => {
    client.send({ type: 'workspace.branches', requestId: crypto.randomUUID(), repoPath });
  };

  const initRepo = (repoPath: string) => {
    client.send({ type: 'workspace.initRepo', requestId: crypto.randomUUID(), repoPath });
  };

  const syncWorkspace = (workspaceId: string) => {
    client.send({ type: 'workspace.sync', requestId: crypto.randomUUID(), workspaceId });
  };

  const removeWorkspace = (workspaceId: string) => {
    client.send({ type: 'workspace.remove', workspaceId });
  };

  const selected = sessions.find((s) => s.id === selectedId) ?? null;

  return (
    <div className="app-shell">
      <TitleBar
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={() => setSidebarCollapsed((c) => !c)}
      />
      <div className="layout">
        <Sidebar
          adapters={adapters}
          workspaces={workspaces}
          projects={projects}
          sessions={sessions}
          selectedId={selectedId}
          connState={connState}
          daemonPort={client.info?.port ?? null}
          isTauri={isTauriEnv()}
          lastError={lastError}
          lastErrorCode={lastErrorCode}
          collapsed={sidebarCollapsed}
          branches={branches}
          onSelect={selectSession}
          onCreateWorkspace={createWorkspace}
          onCreateSession={createSession}
          onKillSession={killSession}
          onRemoveSession={removeSession}
          onSyncWorkspace={syncWorkspace}
          onRemoveWorkspace={removeWorkspace}
          onFetchBranches={fetchBranches}
          onInitRepo={initRepo}
          onAddProject={addProject}
          onRemoveProject={removeProject}
        />

        <main className="panel">
          {selected ? (
            <>
              <header className="panel-header">
                <span className={`lamp ${selected.status}`} />
                <div className="panel-title">
                  <strong className="mono">{selected.title}</strong>
                </div>
                <span className="mono muted panel-status">
                  {t(selected.status === 'running' ? 'session.status.running' : 'session.status.exited')}
                </span>
                {selected.status === 'running' ? (
                  <button
                    className="panel-btn"
                    onClick={() => client.send({ type: 'session.kill', sessionId: selected.id })}
                  >
                    {t('session.action.kill')}
                  </button>
                ) : null}
              </header>
              <TerminalView client={client} session={selected} />
            </>
          ) : (
            <div className="empty">
              <h2>{t('panel.empty.title')}</h2>
              <p>{t('panel.empty.hint')}</p>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
