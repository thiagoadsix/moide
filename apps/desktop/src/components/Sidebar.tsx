import { useEffect, useState, type FormEvent } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import {
  APP_DIR_NAME,
  APP_DISPLAY_NAME,
  slugBranch,
  type AdapterInfo,
  type ProjectInfo,
  type SessionInfo,
  type WorkspaceInfo,
} from '@moide/protocol';
import { isTauriEnv, type ConnState } from '../lib/daemon';
import { useI18n } from '../i18n/I18nProvider';
import { LOCALES } from '../i18n/translations';
import { useLocaleFade } from '../i18n/useLocaleFade';
import { Combobox } from './Combobox';
import { ChevronLeftIcon, FolderIcon, GitBranchIcon, GlobeIcon } from './icons';

const LAST_REPO_STORAGE_KEY = `${APP_DIR_NAME}.lastRepoPath`;

export interface CreateWorkspaceOpts {
  repoPath: string;
  branch: string;
  baseBranch: string;
  parentWorkspaceId?: string;
  adapterId: string;
}

export interface CreateWorkspaceResult {
  ok: boolean;
  code?: string;
  message?: string;
}

interface Props {
  adapters: AdapterInfo[];
  workspaces: WorkspaceInfo[];
  /** Pinned repos — the source of truth for which project groups exist and
   * their order, independent of whether they currently have a workspace. */
  projects: ProjectInfo[];
  sessions: SessionInfo[];
  selectedId: string | null;
  connState: ConnState;
  daemonPort: number | null;
  isTauri: boolean;
  lastError: string | null;
  /** Error code alongside `lastError` — specifically checked for
   * `not_a_repo` to offer the inline "initialize it?" prompt. */
  lastErrorCode: string | null;
  /** Owned by App.tsx — the sidebar fully retracts when collapsed, so the
   * toggle that controls it lives in the title bar instead, outside this
   * component's own DOM. */
  collapsed: boolean;
  /** Local branches of the currently-typed repo path, for the base-branch
   * datalist — refreshed as the user edits/browses to a repo. */
  branches: string[];
  onSelect(sessionId: string): void;
  onCreateWorkspace(opts: CreateWorkspaceOpts): Promise<CreateWorkspaceResult>;
  /** Adds a session to an existing workspace — a workspace can have any
   * number of these running at once. */
  onCreateSession(cwd: string, adapterId: string): void;
  onKillSession(sessionId: string): void;
  onRemoveSession(sessionId: string): void;
  onSyncWorkspace(workspaceId: string): void;
  onRemoveWorkspace(workspaceId: string): void;
  onFetchBranches(repoPath: string): void;
  onInitRepo(repoPath: string): void;
  onAddProject(repoPath: string): void;
  onRemoveProject(projectId: string): void;
}

const CONN_LABEL_KEY: Record<ConnState, string> = {
  connected: 'daemon.status.connected',
  connecting: 'daemon.status.connecting',
  disconnected: 'daemon.status.disconnected',
};

export function Sidebar(props: Props) {
  const {
    adapters,
    workspaces,
    projects,
    sessions,
    selectedId,
    connState,
    daemonPort,
    isTauri,
    lastError,
    lastErrorCode,
    collapsed,
    branches,
  } = props;
  const { locale, setLocale, t } = useI18n();

  const [formOpen, setFormOpen] = useState(false);
  const [repoPath, setRepoPath] = useState(() => localStorage.getItem(LAST_REPO_STORAGE_KEY) ?? '');
  const [branch, setBranch] = useState('');
  const [baseBranch, setBaseBranch] = useState('');
  const [adapterId, setAdapterId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [expandedConflicts, setExpandedConflicts] = useState<string | null>(null);
  /** Set by "New workspace from this branch" — while non-null, the form is
   * locked into creating a child of this workspace: base branch can't be
   * retargeted away from it. */
  const [branchOffParent, setBranchOffParent] = useState<WorkspaceInfo | null>(null);
  const [projectFormOpen, setProjectFormOpen] = useState(false);
  const [newProjectPath, setNewProjectPath] = useState('');
  /** Which project headers and which parent workspaces (by id) currently
   * have their subtree hidden — ephemeral, not persisted across reloads. */
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(new Set());
  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<Set<string>>(new Set());
  /** Workspace id currently showing the inline adapter picker for "+ New
   * session" (only needed when there's more than one available adapter to
   * choose between — a single one creates immediately, no picker). */
  const [newSessionPickerFor, setNewSessionPickerFor] = useState<string | null>(null);

  const toggleSetMember = (set: Set<string>, id: string): Set<string> => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  };

  const branchInUse =
    branch.trim() !== '' &&
    workspaces.some((w) => w.repoPath === repoPath.trim() && w.branch === branch.trim());

  // Worktrees are never typed/browsed — the daemon is the sole authority on
  // where one lands, always under `.worktrees/` (nested inside the parent's
  // own directory for a child workspace). This mirrors that computation
  // purely for a live preview before submitting.
  const worktreePathPreview =
    repoPath.trim() && branch.trim()
      ? `${branchOffParent ? branchOffParent.worktreePath : `${repoPath.trim()}/.worktrees`}/${slugBranch(branch)}`
      : '';

  const taglineRef = useLocaleFade<HTMLParagraphElement>();
  const notTauriHintRef = useLocaleFade<HTMLParagraphElement>();
  const languageLabelRef = useLocaleFade<HTMLSpanElement>();
  const statusLabelRef = useLocaleFade<HTMLSpanElement>();
  const statusPortRef = useLocaleFade<HTMLSpanElement>();

  // Debounced base-branch lookup as the user types/browses to a repo path.
  useEffect(() => {
    if (!formOpen || !repoPath.trim()) return;
    const timer = setTimeout(() => props.onFetchBranches(repoPath.trim()), 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formOpen, repoPath]);

  const browseRepoPath = async () => {
    const picked = await open({ directory: true, multiple: false });
    if (typeof picked === 'string') setRepoPath(picked);
  };

  /** Opens the create-workspace form pre-filled to branch off an existing
   * workspace: same repo, base branch = that workspace's own branch — a
   * "child worktree" one click away instead of retyping the repo path and
   * manually picking a base branch. */
  const branchOffWorkspace = (ws: WorkspaceInfo) => {
    setRepoPath(ws.repoPath);
    setBaseBranch(ws.branch);
    setBranch('');
    setBranchOffParent(ws);
    setFormOpen(true);
  };

  /** Opens the create-workspace form pre-filled with a project's repo path
   * — the "+" on a project header, no base-branch lock. */
  const openFormForProject = (path: string) => {
    setRepoPath(path);
    setBranch('');
    setBaseBranch('');
    setBranchOffParent(null);
    setFormOpen(true);
  };

  const submitCreate = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedRepoPath = repoPath.trim();
    if (!trimmedRepoPath || !branch.trim() || !adapterId || branchInUse) {
      return;
    }
    setSubmitting(true);
    const result = await props.onCreateWorkspace({
      repoPath: trimmedRepoPath,
      branch: branch.trim(),
      baseBranch: baseBranch.trim(),
      parentWorkspaceId: branchOffParent?.id,
      adapterId,
    });
    setSubmitting(false);
    // Only clear/close on success — on failure (e.g. not_a_repo, or the
    // daemon rejecting the path for some other reason) the form stays open
    // with the entered values so the error is visible and fixable, instead
    // of silently closing and looking like nothing happened.
    if (result.ok) {
      localStorage.setItem(LAST_REPO_STORAGE_KEY, trimmedRepoPath);
      setBranch('');
      setBaseBranch('');
      setBranchOffParent(null);
      setFormOpen(false);
    }
  };

  const submitAddProject = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newProjectPath.trim();
    if (!trimmed) return;
    props.onAddProject(trimmed);
    setNewProjectPath('');
    setProjectFormOpen(false);
  };

  const browseNewProjectPath = async () => {
    const picked = await open({ directory: true, multiple: false });
    if (typeof picked === 'string') setNewProjectPath(picked);
  };

  // Group workspaces into a parent/child tree (via parentWorkspaceId) so the
  // sidebar can render children nested under the workspace they were
  // branched off, instead of a flat list where that relationship is
  // invisible. A parent that's since been removed just falls back to
  // rendering its former children as roots.
  const childrenByParent = new Map<string, WorkspaceInfo[]>();
  for (const w of workspaces) {
    if (w.parentWorkspaceId && workspaces.some((p) => p.id === w.parentWorkspaceId)) {
      const list = childrenByParent.get(w.parentWorkspaceId) ?? [];
      list.push(w);
      childrenByParent.set(w.parentWorkspaceId, list);
    }
  }
  const rootWorkspaces = workspaces.filter(
    (w) => !w.parentWorkspaceId || !workspaces.some((p) => p.id === w.parentWorkspaceId),
  );
  // Then group those roots by repo, so each pinned project renders only the
  // trees that actually belong to it.
  const rootWorkspacesByRepo = new Map<string, WorkspaceInfo[]>();
  for (const ws of rootWorkspaces) {
    const list = rootWorkspacesByRepo.get(ws.repoPath) ?? [];
    list.push(ws);
    rootWorkspacesByRepo.set(ws.repoPath, list);
  }

  const renderWorkspaceNode = (ws: WorkspaceInfo, depth: number) => {
    // Sessions belong to a workspace by matching `cwd`, never by reference
    // — a workspace can have zero, one, or many at once.
    const workspaceSessions = sessions.filter((s) => s.cwd === ws.worktreePath);
    const running = workspaceSessions.some((s) => s.status === 'running');
    const children = childrenByParent.get(ws.id) ?? [];
    const nodeCollapsed = collapsedWorkspaces.has(ws.id);
    const toggleNode = () => setCollapsedWorkspaces((prev) => toggleSetMember(prev, ws.id));
    const rowClick = () => {
      // Preserves today's one-click-to-attach for the common case (exactly
      // one session). With zero or several, there's no single obvious
      // target, so the click just reveals the list instead.
      if (workspaceSessions.length === 1) props.onSelect(workspaceSessions[0].id);
      else toggleNode();
    };
    const availableAdapters = adapters.filter((a) => a.available);
    const pickerOpen = newSessionPickerFor === ws.id;
    return (
      <li key={ws.id}>
        <div
          role="button"
          tabIndex={0}
          title={ws.branch}
          className={`session-row ${selectedId && workspaceSessions.some((s) => s.id === selectedId) ? 'selected' : ''}`}
          onClick={rowClick}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') rowClick();
          }}
        >
          <button
            type="button"
            className="workspace-node-toggle"
            title={t('workspace.node.toggle')}
            onClick={(e) => {
              e.stopPropagation();
              toggleNode();
            }}
          >
            <ChevronLeftIcon
              className={`chevron ${nodeCollapsed ? 'chevron-collapsed' : 'chevron-expanded'}`}
            />
          </button>
          {depth > 0 ? (
            <span className="workspace-tree-connector" aria-hidden>
              ↳
            </span>
          ) : null}
          <span className={`lamp ${running ? 'running' : 'exited'}`} />
          <span className="session-title">{ws.branch}</span>

          {ws.rebasing ? (
            <button
              type="button"
              className="workspace-flag workspace-flag-rebasing workspace-flag-btn"
              title={t('workspace.sync.conflict', { count: ws.conflicts.length })}
              onClick={(e) => {
                e.stopPropagation();
                setExpandedConflicts((cur) => (cur === ws.id ? null : ws.id));
              }}
            >
              <GitBranchIcon />
              <span>{ws.conflicts.length}</span>
            </button>
          ) : (
            <>
              {ws.behind ? (
                <button
                  type="button"
                  className="workspace-badge workspace-badge-btn"
                  title={t('workspace.status.behind', { count: ws.behind })}
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onSyncWorkspace(ws.id);
                  }}
                >
                  ↓{ws.behind}
                </button>
              ) : null}
              {ws.ahead ? (
                <span
                  className="workspace-badge"
                  title={t('workspace.status.ahead', { count: ws.ahead })}
                >
                  ↑{ws.ahead}
                </span>
              ) : null}
            </>
          )}
          {ws.dirty ? (
            <span className="workspace-dirty" title={t('workspace.status.dirty')} />
          ) : null}

          <button
            className="row-x"
            title={t('workspace.action.branchOff')}
            onClick={(e) => {
              e.stopPropagation();
              branchOffWorkspace(ws);
            }}
          >
            +
          </button>
          <button
            className="row-x"
            title={t('workspace.action.sync', { branch: ws.baseBranch })}
            onClick={(e) => {
              e.stopPropagation();
              props.onSyncWorkspace(ws.id);
            }}
          >
            ⟳
          </button>
          <button
            className="row-x"
            title={t('workspace.action.remove')}
            onClick={(e) => {
              e.stopPropagation();
              props.onRemoveWorkspace(ws.id);
            }}
          >
            ×
          </button>
        </div>
        {expandedConflicts === ws.id ? (
          <div className="workspace-conflict-panel">
            <p>{t('workspace.sync.conflict', { count: ws.conflicts.length })}</p>
            <ul>
              {ws.conflicts.map((f) => (
                <li key={f} className="mono workspace-conflict-file">
                  {f}
                </li>
              ))}
            </ul>
            <p className="hint">{t('workspace.sync.conflict.hint')}</p>
          </div>
        ) : null}
        {!nodeCollapsed ? (
          <ul className="workspace-session-list">
            {workspaceSessions.map((session) => (
              <li
                key={session.id}
                role="button"
                tabIndex={0}
                className={`workspace-session-row ${selectedId === session.id ? 'selected' : ''}`}
                onClick={() => props.onSelect(session.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') props.onSelect(session.id);
                }}
              >
                <span className={`lamp ${session.status === 'running' ? 'running' : 'exited'}`} />
                <span className="session-title">
                  {adapters.find((a) => a.id === session.adapterId)?.label ?? session.adapterId}
                </span>
                {session.status === 'running' ? (
                  <button
                    className="row-x"
                    title={t('session.action.kill')}
                    onClick={(e) => {
                      e.stopPropagation();
                      props.onKillSession(session.id);
                    }}
                  >
                    ⏻
                  </button>
                ) : (
                  <button
                    className="row-x"
                    title={t('session.action.remove')}
                    onClick={(e) => {
                      e.stopPropagation();
                      props.onRemoveSession(session.id);
                    }}
                  >
                    ×
                  </button>
                )}
              </li>
            ))}
            <li className="workspace-session-add-row">
              {pickerOpen ? (
                <div className="workspace-session-add-picker">
                  {availableAdapters.map((a) => (
                    <button
                      key={a.id}
                      type="button"
                      className="nav-item"
                      onClick={() => {
                        props.onCreateSession(ws.worktreePath, a.id);
                        setNewSessionPickerFor(null);
                      }}
                    >
                      <span className="nav-item-label">{a.label}</span>
                    </button>
                  ))}
                  <button
                    type="button"
                    className="row-x"
                    title={t('workspace.form.cancel')}
                    onClick={() => setNewSessionPickerFor(null)}
                  >
                    ×
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="workspace-session-add"
                  onClick={() => {
                    if (availableAdapters.length === 1) {
                      props.onCreateSession(ws.worktreePath, availableAdapters[0].id);
                    } else if (availableAdapters.length > 1) {
                      setNewSessionPickerFor(ws.id);
                    }
                  }}
                >
                  + {t('workspace.session.add')}
                </button>
              )}
            </li>
          </ul>
        ) : null}
        {children.length > 0 && !nodeCollapsed ? (
          <ul className="session-sublist">{children.map((child) => renderWorkspaceNode(child, depth + 1))}</ul>
        ) : null}
      </li>
    );
  };

  return (
    <aside className={`sidebar ${collapsed ? 'collapsed' : ''}`}>
      <div className="sidebar-inner">
        <header className="sidebar-header">
          <span className="brand-glyph" aria-hidden>
            🤖
          </span>
          <div className="brand-text">
            <h1>{APP_DISPLAY_NAME}</h1>
            <p ref={taglineRef} className="i18n-fade">
              {t('brand.tagline')}
            </p>
          </div>
        </header>

        <nav className="sidebar-nav">
          <div className="nav-group nav-group-grow">
            <p className="nav-group-label">
              <GitBranchIcon />
              <span className="nav-group-label-text">{t('workspace.group.label')}</span>
            </p>

            <button
              type="button"
              className="nav-item"
              onClick={() => {
                setBranchOffParent(null);
                setFormOpen((v) => !v);
              }}
            >
              <span className="nav-item-label">{t('workspace.new.action')}</span>
            </button>
            <button
              type="button"
              className="nav-item"
              onClick={() => setProjectFormOpen((v) => !v)}
            >
              <span className="nav-item-label">{t('workspace.project.add')}</span>
            </button>

            {formOpen ? (
              <form className="workspace-form" onSubmit={submitCreate}>
                {branchOffParent ? (
                  <p className="hint workspace-form-parent-hint">
                    {t('workspace.form.branchingFrom', { branch: branchOffParent.branch })}
                  </p>
                ) : null}
                <div className="field">
                  <input
                    className="mono"
                    value={repoPath}
                    onChange={(e) => setRepoPath(e.target.value)}
                    placeholder={t('workspace.form.repoPath.placeholder')}
                    aria-label={t('workspace.form.repoPath.label')}
                    spellCheck={false}
                  />
                  {isTauri ? (
                    <button
                      type="button"
                      className="field-browse-btn"
                      title={t('workspace.form.browse')}
                      onClick={browseRepoPath}
                    >
                      <FolderIcon />
                    </button>
                  ) : null}
                </div>
                <div className="field">
                  <Combobox
                    value={branch}
                    onChange={setBranch}
                    options={branches}
                    placeholder={t('workspace.form.branch.placeholder')}
                    ariaLabel={t('workspace.form.branch.label')}
                  />
                </div>
                {branchInUse ? <p className="hint">{t('workspace.form.branchInUse')}</p> : null}
                <div className="field">
                  <input
                    className="mono"
                    value={worktreePathPreview}
                    aria-label={t('workspace.form.worktreePath.label')}
                    disabled
                  />
                </div>
                <div className="field">
                  <Combobox
                    value={baseBranch}
                    onChange={setBaseBranch}
                    options={branches}
                    placeholder={t('workspace.form.baseBranch.placeholder')}
                    ariaLabel={t('workspace.form.baseBranch.label')}
                    disabled={branchOffParent !== null}
                  />
                </div>
                {branchOffParent ? (
                  <p className="hint">{t('workspace.form.baseBranchLocked')}</p>
                ) : null}

                <div className="workspace-adapter-picker">
                  {adapters.map((adapter) => (
                    <button
                      key={adapter.id}
                      type="button"
                      className={
                        adapter.id === adapterId ? 'nav-item nav-item-selected' : 'nav-item'
                      }
                      disabled={!adapter.available}
                      title={adapter.label}
                      onClick={() => setAdapterId(adapter.id)}
                    >
                      <span className="nav-item-label">{adapter.label}</span>
                    </button>
                  ))}
                </div>

                {lastErrorCode === 'not_a_repo' ? (
                  <div className="workspace-init-prompt">
                    <p>{t('workspace.form.notARepo')}</p>
                    <button
                      type="button"
                      className="nav-item nav-item-primary"
                      onClick={() => props.onInitRepo(repoPath.trim())}
                    >
                      <span className="nav-item-label">{t('workspace.form.initRepo')}</span>
                    </button>
                  </div>
                ) : null}

                <div className="workspace-form-actions">
                  <button
                    type="button"
                    className="nav-item"
                    onClick={() => {
                      setFormOpen(false);
                      setBranchOffParent(null);
                    }}
                  >
                    <span className="nav-item-label">{t('workspace.form.cancel')}</span>
                  </button>
                  <button
                    type="submit"
                    className="nav-item nav-item-primary"
                    disabled={!repoPath.trim() || !branch.trim() || !adapterId || branchInUse || submitting}
                  >
                    <span className="nav-item-label">
                      {submitting ? t('workspace.form.submitting') : t('workspace.form.submit')}
                    </span>
                  </button>
                </div>
              </form>
            ) : null}

            {projectFormOpen ? (
              <form className="workspace-form" onSubmit={submitAddProject}>
                <div className="field">
                  <input
                    className="mono"
                    value={newProjectPath}
                    onChange={(e) => setNewProjectPath(e.target.value)}
                    placeholder={t('workspace.form.repoPath.placeholder')}
                    aria-label={t('workspace.form.repoPath.label')}
                    spellCheck={false}
                  />
                  {isTauri ? (
                    <button
                      type="button"
                      className="field-browse-btn"
                      title={t('workspace.form.browse')}
                      onClick={browseNewProjectPath}
                    >
                      <FolderIcon />
                    </button>
                  ) : null}
                </div>
                <div className="workspace-form-actions">
                  <button
                    type="button"
                    className="nav-item"
                    onClick={() => setProjectFormOpen(false)}
                  >
                    <span className="nav-item-label">{t('workspace.form.cancel')}</span>
                  </button>
                  <button
                    type="submit"
                    className="nav-item nav-item-primary"
                    disabled={!newProjectPath.trim()}
                  >
                    <span className="nav-item-label">{t('workspace.project.submit')}</span>
                  </button>
                </div>
              </form>
            ) : null}

            <ul className="session-list">
              {projects.length === 0 ? (
                <li className="session-empty">{t('workspace.list.empty')}</li>
              ) : (
                projects.map((project) => {
                  const projectWorkspaces = rootWorkspacesByRepo.get(project.repoPath) ?? [];
                  const projectCollapsed = collapsedProjects.has(project.id);
                  return (
                    <li key={project.id} className="workspace-project-block">
                      <div
                        role="button"
                        tabIndex={0}
                        className="workspace-project"
                        onClick={() =>
                          setCollapsedProjects((prev) => toggleSetMember(prev, project.id))
                        }
                        onKeyDown={(e) => {
                          if (e.key !== 'Enter' && e.key !== ' ') return;
                          setCollapsedProjects((prev) => toggleSetMember(prev, project.id));
                        }}
                      >
                        <ChevronLeftIcon
                          className={`chevron ${projectCollapsed ? 'chevron-collapsed' : 'chevron-expanded'}`}
                        />
                        <FolderIcon />
                        <span className="workspace-project-name" title={project.repoPath}>
                          {project.name}
                        </span>
                        <button
                          type="button"
                          className="row-x"
                          title={t('workspace.new.action')}
                          onClick={(e) => {
                            e.stopPropagation();
                            openFormForProject(project.repoPath);
                          }}
                        >
                          +
                        </button>
                        <button
                          type="button"
                          className="row-x"
                          title={t('workspace.project.remove')}
                          onClick={(e) => {
                            e.stopPropagation();
                            props.onRemoveProject(project.id);
                          }}
                        >
                          ×
                        </button>
                      </div>
                      {!projectCollapsed ? (
                        projectWorkspaces.length === 0 ? (
                          <p className="workspace-project-empty">{t('workspace.list.empty')}</p>
                        ) : (
                          <ul className="workspace-project-tree">
                            {projectWorkspaces.map((ws) => renderWorkspaceNode(ws, 0))}
                          </ul>
                        )
                      ) : null}
                    </li>
                  );
                })
              )}
            </ul>
          </div>
        </nav>

        <footer className="sidebar-footer">
          {lastError && lastErrorCode !== 'not_a_repo' ? (
            <p className="error-banner">{lastError}</p>
          ) : null}
          {!isTauri ? (
            <p ref={notTauriHintRef} className="hint i18n-fade">
              {t('daemon.notTauri')}
            </p>
          ) : null}

          <div className="footer-row">
            <span className="footer-row-icon">
              <GlobeIcon />
            </span>
            <span ref={languageLabelRef} className="footer-row-label i18n-fade">
              {t('language.label')}
            </span>
            <div className="locale-switch">
              {LOCALES.map((l) => (
                <button
                  key={l}
                  className={l === locale ? 'locale-btn active' : 'locale-btn'}
                  onClick={() => setLocale(l)}
                >
                  {l === 'en' ? 'EN' : 'PT'}
                </button>
              ))}
            </div>
          </div>

          <div className="status-row">
            <span className="status-avatar">
              <span className={`lamp ${connState === 'connected' ? 'running' : 'exited'}`} />
            </span>
            <div className="status-text">
              <span ref={statusLabelRef} className="status-label i18n-fade">
                {t(CONN_LABEL_KEY[connState])}
              </span>
              {connState === 'connected' && daemonPort ? (
                <span ref={statusPortRef} className="mono muted status-port i18n-fade">
                  {t('daemon.status.port', { port: daemonPort })}
                </span>
              ) : null}
            </div>
          </div>
        </footer>
      </div>
    </aside>
  );
}
