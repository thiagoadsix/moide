import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentAdapter } from '@moide/adapters';
import {
  slugBranch,
  type GitSettings,
  type SessionInfo,
  type SetupScript,
  type WorkspaceInfo,
} from '@moide/protocol';
import { readJsonFile, workspacesFilePath, writeJsonFile } from '../lib/config.js';
import * as git from '../lib/git.js';
import type { SessionManager, Subscriber } from './session-manager.js';

export class WorkspaceError extends Error {
  constructor(
    public code: string,
    message: string,
    /** Interpolation values for the UI's translated copy of this code — see
     * `params` on the `error` protocol message. */
    public params?: Record<string, string>,
  ) {
    super(message);
    this.name = 'WorkspaceError';
  }
}

/** How long removal waits for a just-killed session's process to actually
 * exit before touching its worktree (see SessionManager.waitForExit). */
const KILL_WAIT_MS = 5000;

/** Expands a leading `~`/`~/` to the home dir — git (and `path.join`) never
 * expand `~` themselves (only a shell does), so a `worktreesDir` like
 * `~/.moide/worktrees` typed into Settings would otherwise be taken
 * literally and create a folder actually named `~`. */
function expandHome(p: string): string {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

/** Canonicalizes a path, falling back to the input if it can't be resolved
 * (e.g. a broken symlink) — so setup-script dedup compares the same
 * byte-for-byte path git and the rest of the daemon store. */
function safeRealpath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

/** Single-quotes a string for safe embedding in a `bash -lc '…'` body — the
 * only unsafe char inside single quotes is `'` itself, closed and re-opened
 * the standard way (`'\''`). Used for setup script paths, which can contain
 * spaces or other shell metacharacters. */
function shSingleQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

interface ManagedWorkspace {
  info: WorkspaceInfo;
}

/** What actually survives a daemon restart — everything else on
 * `WorkspaceInfo` (`ahead`/`behind`/`dirty`/`rebasing`/`conflicts`) is
 * ephemeral and recomputed by `init()`/`refreshStatus()`. Sessions are never
 * persisted at all (they never survive a restart either way) and are never
 * referenced here — see `WorkspaceInfoSchema`'s doc comment. */
interface PersistedWorkspace {
  id: string;
  repoPath: string;
  worktreePath: string;
  branch: string;
  baseBranch: string;
  parentWorkspaceId: string | null;
  /** The agent to (re)launch after setup — see `WorkspaceInfo.adapterId`.
   * Absent in files written before this field existed; defaulted to `''`
   * on restore. */
  adapterId: string;
  createdAt: number;
}

export interface SyncResult {
  ok: boolean;
  ahead: number;
  behind: number;
  dirty: boolean;
  conflicts: string[];
}

/** What `createCore` hands back: the registered workspace plus the setup
 * kickoff — no agent is launched (that's the caller's tail: `create()` for
 * the bundled agent, team creation for member fan-out). */
export interface WorkspaceCoreResult {
  workspace: WorkspaceInfo;
  /** The transient setup session streaming the scripts' output, or `null`
   * when no setup ran. */
  setupSession: SessionInfo | null;
  /** Resolves when setup finishes: the setup session's exit code (`null` if
   * it exited without a readable code), or `null` immediately when there was
   * nothing to run. */
  setupDone: Promise<number | null>;
}

/**
 * A git worktree. Owns the `git worktree`/rebase shell-outs (via
 * `./git.js`) and delegates session lifecycle to `SessionManager` — this is
 * the only direction the dependency runs; `SessionManager` has no knowledge
 * of workspaces. A workspace can have zero, one, or many live sessions at
 * once; "which sessions belong to this workspace" is derived (by every
 * caller — the UI, `remove()` here) by matching `SessionInfo.cwd` against
 * `worktreePath`, never tracked as a reference on the workspace itself.
 */
export class WorkspaceManager {
  private workspaces = new Map<string, ManagedWorkspace>();
  private gitBinary: string | null | undefined;
  /** Worktree paths currently mid-`remove()` — checked by `server.ts`'s
   * `session.create` handler so a "+ New session" click can't race a
   * teardown and spawn a PTY into a directory that's about to vanish. */
  private removingWorktreePaths = new Set<string>();

  constructor(
    private sessionManager: SessionManager,
    private adapters: Map<string, AgentAdapter>,
    /** Global listeners (all connections) for lifecycle events. */
    private broadcastAll: Subscriber,
    /** Plain callback into `SettingsManager` (same closure-injection style as
     * `ProjectManager`'s `hasWorkspacesForRepo`) rather than importing it
     * directly — avoids a cycle. */
    private getGitSettings: () => GitSettings,
    /** Global setup script paths from `Settings.worktreeSetup`. */
    private getWorktreeSetup: () => string[],
    /** Per-project setup script paths for a canonical repo path (empty if the
     * repo isn't pinned) — see `ProjectManager.getSetup`. */
    private getProjectSetup: (repoPath: string) => string[],
    /** Whether committed `.moide/setup*` scripts are trusted for a repo. */
    private isRepoTrusted: (repoPath: string) => boolean,
    /** Persists trust for a repo's committed setup scripts. */
    private trustRepo: (repoPath: string) => void,
  ) {}

  list(): WorkspaceInfo[] {
    return [...this.workspaces.values()].map((w) => w.info);
  }

  isRemoving(worktreePath: string): boolean {
    return this.removingWorktreePaths.has(worktreePath);
  }

  /** Restores persisted workspaces on daemon startup — never blindly
   * trusted: a worktree can be deleted outside the app while the daemon is
   * down, so each entry is checked against `git worktree list` for its repo
   * before being restored. Dropped entries are logged, not kept as zombie
   * rows. Called once from `index.ts` before the server starts accepting
   * connections. */
  async init(): Promise<void> {
    const persisted = readJsonFile<PersistedWorkspace[]>(workspacesFilePath(), []);
    if (persisted.length === 0) return;
    const bin = await this.requireGitBinary();

    const byRepo = new Map<string, PersistedWorkspace[]>();
    for (const entry of persisted) {
      const list = byRepo.get(entry.repoPath) ?? [];
      list.push(entry);
      byRepo.set(entry.repoPath, list);
    }

    for (const [repoPath, entries] of byRepo) {
      if (!(await git.isGitRepo(bin, repoPath).catch(() => false))) {
        console.warn(
          `[workspace-manager] dropping ${entries.length} persisted workspace(s) — repo not found: ${repoPath}`,
        );
        continue;
      }
      const validPaths = await git.listWorktreePaths(bin, repoPath).catch(() => new Set<string>());
      for (const entry of entries) {
        if (!validPaths.has(entry.worktreePath)) {
          console.warn(
            `[workspace-manager] dropping persisted workspace — worktree no longer registered: ${entry.worktreePath}`,
          );
          continue;
        }
        const info = await this.refreshStatus(bin, {
          ...entry,
          adapterId: entry.adapterId ?? '',
          ahead: null,
          behind: null,
          dirty: null,
          rebasing: false,
          conflicts: [],
        });
        this.workspaces.set(entry.id, { info });
      }
    }
  }

  /** For the create-workspace form's base-branch picker. Returns an empty
   * list rather than throwing if `repoPath` isn't a valid repo yet — the
   * user may still be typing/browsing to it. */
  async listBranches(repoPath: string): Promise<string[]> {
    const bin = await this.requireGitBinary();
    const path = repoPath.trim();
    if (!path || !(await git.isGitRepo(bin, path))) return [];
    return git.listBranches(bin, path);
  }

  /** Offered by the UI when `create` fails with `not_a_repo` — turns
   * `repoPath` into a real git repo (init + an initial empty commit, since
   * `worktree add` needs a valid base ref) so the user can retry create
   * right after instead of being stuck. */
  async initRepo(repoPath: string): Promise<void> {
    const bin = await this.requireGitBinary();
    const path = repoPath.trim();
    if (!path) {
      throw new WorkspaceError('invalid_path', 'Repository path is required.');
    }
    try {
      await git.initRepo(bin, path);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new WorkspaceError(
        'init_failed',
        `Couldn't initialize a git repository at ${path}. (${detail})`,
      );
    }
  }

  /** Recomputes ahead/behind/dirty/rebasing for every stored workspace —
   * cheap local git reads, not a background poll (called on mount and on
   * row-select from the UI). */
  async refreshAll(): Promise<WorkspaceInfo[]> {
    const bin = await this.requireGitBinary();
    await Promise.all(
      [...this.workspaces.values()].map(async (managed) => {
        managed.info = await this.refreshStatus(bin, managed.info);
      }),
    );
    return this.list();
  }

  /** Creates the workspace AND launches its bundled agent session — the
   * `workspace.create` wire path. Thin composition over `createCore` (the
   * agent-less worktree core) plus the agent-launch tail: with no setup
   * scripts the agent launches directly and is the returned session; with
   * setup, the returned session is the transient setup session and the agent
   * launches asynchronously once setup exits 0 (see
   * `launchAgentAfterSetup`). */
  async create(opts: {
    repoPath: string;
    branch: string;
    baseBranch?: string;
    parentWorkspaceId?: string;
    adapterId: string;
    /** Name for the bundled initial session — see `SessionManager.create`. */
    name?: string;
    /** Grants trust for this repo's committed `.moide/setup*` scripts before
     * resolving them (create dialog's "trust & run" checkbox). */
    trustRepoSetup?: boolean;
    cols: number;
    rows: number;
  }): Promise<{ workspace: WorkspaceInfo; session: SessionInfo }> {
    // Only this wire path launches the bundled agent, so only it requires a
    // real adapter — checked before any worktree is created. `createCore`
    // treats `adapterId` as plain workspace data (teams bring their own
    // member launches).
    if (!this.adapters.has(opts.adapterId)) {
      throw new WorkspaceError('adapter_not_found', `Unknown adapter: ${opts.adapterId}`);
    }

    const { workspace, setupSession, setupDone } = await this.createCore({
      repoPath: opts.repoPath,
      branch: opts.branch,
      baseBranch: opts.baseBranch,
      parentWorkspaceId: opts.parentWorkspaceId,
      adapterId: opts.adapterId,
      trustRepoSetup: opts.trustRepoSetup,
      cols: opts.cols,
      rows: opts.rows,
    });

    if (!setupSession) {
      // No setup ran — launch the agent directly; its session is the reply's.
      try {
        const session = await this.sessionManager.create({
          adapterId: opts.adapterId,
          cwd: workspace.worktreePath,
          name: opts.name,
          cols: opts.cols,
          rows: opts.rows,
        });
        return { workspace, session };
      } catch (err) {
        // A bad adapter/launch failure should never leave an orphaned
        // worktree — nor a registered workspace pointing at one (the core
        // registers/persists before returning).
        const bin = await this.requireGitBinary();
        await git.worktreeRemove(bin, workspace.repoPath, workspace.worktreePath).catch(() => {});
        this.workspaces.delete(workspace.id);
        this.persist();
        throw err;
      }
    }

    this.launchAgentAfterSetup(setupDone, {
      adapterId: opts.adapterId,
      cwd: workspace.worktreePath,
      name: opts.name,
      cols: opts.cols,
      rows: opts.rows,
    });
    return { workspace, session: setupSession };
  }

  /**
   * Agent-less workspace core: everything `create()` does up to and including
   * worktree creation + setup kickoff, WITHOUT launching any agent — the seam
   * team creation builds on (a team brings its own member launches, gated on
   * `setupDone`). Rejects with the same typed `WorkspaceError` codes as
   * `create()` for the shared validation path. The workspace is registered
   * and persisted before returning; when setup scripts resolve for the repo,
   * a transient setup session is spawned in the fresh worktree (identical
   * semantics to `create()`'s) and `setupDone` resolves with its exit code —
   * `null` when there was nothing to run (or no bash to run it).
   */
  async createCore(opts: {
    repoPath: string;
    branch: string;
    baseBranch?: string;
    parentWorkspaceId?: string;
    /** Recorded on `WorkspaceInfo.adapterId` (persisted; "Re-run setup"
     * relaunches it) — accepted as data, never looked up here. */
    adapterId: string;
    /** Grants trust for this repo's committed `.moide/setup*` scripts before
     * resolving them (create dialog's "trust & run" checkbox). */
    trustRepoSetup?: boolean;
    /** Terminal size for the transient setup session, when one runs. */
    cols: number;
    rows: number;
  }): Promise<WorkspaceCoreResult> {
    const branch = opts.branch.trim();
    if (!branch) {
      throw new WorkspaceError('invalid_branch', 'Branch name is required.');
    }
    const typedRepoPath = opts.repoPath.trim();

    const bin = await this.requireGitBinary();
    if (!(await git.isGitRepo(bin, typedRepoPath))) {
      throw new WorkspaceError('not_a_repo', `Not a git repository: ${typedRepoPath}`);
    }
    // Resolve symlinks (e.g. macOS's `/tmp` -> `/private/tmp`) so the stored
    // path matches byte-for-byte what `git worktree list --porcelain`
    // reports — `init()`'s startup reconciliation compares them as plain
    // strings, and git always reports the canonical path.
    const repoPath = fs.realpathSync(typedRepoPath);
    const gitSettings = this.getGitSettings();
    const baseBranch =
      opts.baseBranch?.trim() || gitSettings.defaultBaseBranch || (await git.currentBranch(bin, repoPath));

    // A stale/removed parent id is dropped rather than rejected — a "New
    // workspace from this branch" click racing a parent removal shouldn't
    // block creating the child, just its tree placement (and where its
    // worktree nests on disk).
    const parent = opts.parentWorkspaceId ? this.workspaces.get(opts.parentWorkspaceId) : undefined;
    const parentWorkspaceId = parent ? parent.info.id : null;
    // Worktrees live under `<repoPath>/.worktrees/` by default, or under
    // `Settings.git.worktreesDir` (namespaced by repo folder name, since
    // that directory can be shared across repos) when configured — never
    // wherever the client asks. A child nests inside its parent's own
    // directory either way, so the tree on disk mirrors the sidebar's
    // parent/child tree exactly regardless of this setting.
    const worktreeBase = parent
      ? parent.info.worktreePath
      : gitSettings.worktreesDir
        ? path.join(expandHome(gitSettings.worktreesDir), path.basename(repoPath))
        : path.join(repoPath, '.worktrees');
    const worktreePath = path.join(worktreeBase, slugBranch(branch));

    // A branch can only be checked out in one worktree at a time — this is
    // the common case where `branch` is already the repo's own currently
    // checked-out branch (e.g. "main"), not just a name collision with
    // another moIDE workspace. Caught ahead of `worktreeAdd` so the failure
    // is a clear message instead of a raw git stack trace.
    const existingWorktree = await git.findWorktreeForBranch(bin, repoPath, branch);
    if (existingWorktree) {
      // The common case: `branch` is whatever the repo's root folder itself
      // has checked out (e.g. cloning a repo checks out "main" there by
      // default) — naming the folder is more useful here than its full path,
      // and there's no "other workspace" to point at. Anything else is a
      // genuinely separate worktree (another moIDE workspace, or one the
      // user made by hand), where the path is the useful part. Split into
      // two codes (rather than one code + a boolean) so the UI can pick a
      // fully translated message per case — see `params` on `WorkspaceError`.
      if (existingWorktree === repoPath) {
        const repoName = path.basename(repoPath);
        throw new WorkspaceError(
          'branch_checked_out_here',
          `Can't create a workspace for "${branch}" — that's the branch already checked out in "${repoName}" itself. Pick a different branch.`,
          { branch, repoName },
        );
      }
      throw new WorkspaceError(
        'branch_checked_out_elsewhere',
        `Can't create a workspace for "${branch}" — it's already checked out at ${existingWorktree}. Pick a different branch, or remove that workspace first.`,
        { branch, path: existingWorktree },
      );
    }

    // A brand-new branch is cut from `baseBranch`; reject a base that doesn't
    // exist in this repo (e.g. a global default like "develop" set in
    // Settings but absent here) with a clear, actionable message up front,
    // instead of letting `worktree add` fail with a raw "invalid reference"
    // dump. Only checked in the new-branch case — reusing an existing branch
    // ignores `baseBranch` entirely (see `worktreeAdd`).
    if (
      !(await git.branchExists(bin, repoPath, branch)) &&
      !(await git.refExists(bin, repoPath, baseBranch))
    ) {
      throw new WorkspaceError(
        'base_branch_not_found',
        `Base branch "${baseBranch}" doesn't exist in this repository. Pick a different base branch.`,
        { baseBranch },
      );
    }

    await git.worktreeAdd(bin, repoPath, branch, worktreePath, baseBranch);
    // Only relevant when the worktree actually lives inside the repo (the
    // default) — a `worktreesDir` override puts it outside entirely, so
    // there's nothing in the repo's own working tree to ignore.
    if (!gitSettings.worktreesDir) {
      await git.ensureWorktreesIgnored(repoPath);
    }

    const id = randomUUID();

    // Setup scripts run in the fresh worktree before anything else launches
    // in it (see `resolveSetup`). Trust is persisted first (if the create
    // dialog granted it) so committed `.moide/setup*` scripts are included
    // in this very create, not just the next one.
    if (opts.trustRepoSetup) this.trustRepo(repoPath);
    const { scripts, untrustedCommitted } = this.resolveSetup(
      repoPath,
      this.isRepoTrusted(repoPath),
    );
    const bash = resolveBash();
    if (scripts.length > 0 && !bash) {
      console.warn('[workspace-manager] setup scripts configured but no bash found — skipping setup');
    }
    let setupSession: SessionInfo | null = null;
    let setupDone: Promise<number | null> = Promise.resolve(null);
    if (scripts.length > 0 && bash) {
      try {
        const spawned = this.spawnSetupSession({
          scripts,
          untrustedCount: untrustedCommitted.length,
          worktree: {
            id,
            repoPath,
            worktreePath,
            branch,
            baseBranch,
            parentWorktree: parent?.info.worktreePath ?? '',
          },
          bash,
          cols: opts.cols,
          rows: opts.rows,
        });
        setupSession = spawned.info;
        setupDone = spawned.exited;
      } catch (err) {
        // A setup-session spawn failure should never leave an orphaned
        // worktree.
        await git.worktreeRemove(bin, repoPath, worktreePath).catch(() => {});
        throw err;
      }
    }

    const info = await this.refreshStatus(bin, {
      id,
      repoPath,
      worktreePath,
      branch,
      baseBranch,
      parentWorkspaceId,
      adapterId: opts.adapterId,
      ahead: null,
      behind: null,
      dirty: null,
      rebasing: false,
      conflicts: [],
      createdAt: Date.now(),
    });

    this.workspaces.set(id, { info });
    this.persist();
    return { workspace: info, setupSession, setupDone };
  }

  /** Re-runs a workspace's setup scripts (the "Re-run setup" action after a
   * setup failure) — spawns a fresh setup session in its worktree and, on
   * success, launches its recorded agent. Returns the setup session so the
   * caller can surface it in the UI. */
  async runSetup(workspaceId: string, cols: number, rows: number): Promise<SessionInfo> {
    const managed = this.mustGet(workspaceId);
    const { info } = managed;
    const { scripts, untrustedCommitted } = this.resolveSetup(
      info.repoPath,
      this.isRepoTrusted(info.repoPath),
    );
    const bash = resolveBash();
    if (scripts.length === 0 || !bash) {
      // Nothing to run (or no shell to run it) — fall back to launching the
      // agent directly, so "Re-run setup" is never a dead end.
      const session = await this.sessionManager.create({
        adapterId: info.adapterId || 'shell',
        cwd: info.worktreePath,
        cols,
        rows,
      });
      return session;
    }
    return this.runSetupSession({
      scripts,
      untrustedCount: untrustedCommitted.length,
      worktree: {
        id: info.id,
        repoPath: info.repoPath,
        worktreePath: info.worktreePath,
        branch: info.branch,
        baseBranch: info.baseBranch,
        parentWorktree: '',
      },
      adapterId: info.adapterId || 'shell',
      bash,
      cols,
      rows,
    });
  }

  /** For the create dialog's transparency list + trust checkbox: resolves
   * which setup scripts would run for a (possibly not-yet-canonical) repo
   * path, plus whether committed scripts are being withheld pending trust.
   * Never throws — a path that isn't a real directory yields nothing. */
  previewSetup(repoPath: string): { scripts: SetupScript[]; hasUntrustedCommitted: boolean } {
    const trimmed = repoPath.trim();
    if (!trimmed || !fs.existsSync(trimmed)) {
      return { scripts: [], hasUntrustedCommitted: false };
    }
    const canonical = safeRealpath(trimmed);
    const { scripts, untrustedCommitted } = this.resolveSetup(
      canonical,
      this.isRepoTrusted(canonical),
    );
    return { scripts, hasUntrustedCommitted: untrustedCommitted.length > 0 };
  }

  /** Resolves the ordered, deduped setup scripts for a repo. Priority (first
   * occurrence of a path wins on dedup): global `Settings.worktreeSetup`,
   * then per-project `ProjectInfo.setupScripts` (both typed paths, trusted by
   * provenance), then committed `.moide/setup.d/*.sh` (sorted) + `.moide/setup.sh`
   * — the last only when `trusted`, since committed scripts arrive via git.
   * A directory entry expands to its sorted `*.sh` children; missing paths are
   * dropped. `repoPath` must already be canonical (realpath). */
  resolveSetup(
    repoPath: string,
    trusted: boolean,
  ): { scripts: SetupScript[]; untrustedCommitted: string[] } {
    const seen = new Set<string>();
    const scripts: SetupScript[] = [];
    const add = (rawPath: string, source: SetupScript['source']) => {
      for (const file of expandScriptEntry(rawPath, repoPath)) {
        if (seen.has(file)) continue;
        seen.add(file);
        scripts.push({ path: file, source });
      }
    };
    for (const p of this.getWorktreeSetup()) add(p, 'global');
    for (const p of this.getProjectSetup(repoPath)) add(p, 'project');

    const committed = committedScriptFiles(repoPath);
    if (trusted) {
      for (const file of committed) {
        if (seen.has(file)) continue;
        seen.add(file);
        scripts.push({ path: file, source: 'committed' });
      }
      return { scripts, untrustedCommitted: [] };
    }
    // Not trusted: committed scripts are withheld but reported so the UI can
    // offer a trust checkbox. Exclude any already covered by a typed path.
    const untrustedCommitted = committed.filter((f) => !seen.has(f));
    return { scripts, untrustedCommitted };
  }

  /** Spawns the setup session and wires the post-success agent launch —
   * see `spawnSetupSession`/`launchAgentAfterSetup` for each half. Used by
   * `runSetup` ("Re-run setup"); `create()` composes the same halves itself
   * so `createCore` stays agent-less. */
  private runSetupSession(params: {
    scripts: SetupScript[];
    untrustedCount: number;
    worktree: {
      id: string;
      repoPath: string;
      worktreePath: string;
      branch: string;
      baseBranch: string;
      parentWorktree: string;
    };
    adapterId: string;
    name?: string;
    bash: string;
    cols: number;
    rows: number;
  }): SessionInfo {
    const { info, exited } = this.spawnSetupSession(params);
    this.launchAgentAfterSetup(exited, {
      adapterId: params.adapterId,
      cwd: params.worktree.worktreePath,
      name: params.name,
      cols: params.cols,
      rows: params.rows,
    });
    return info;
  }

  /** Spawns the transient setup session streaming the scripts' output —
   * spawn only, no agent wiring: what (if anything) launches after it exits
   * is the caller's business (`launchAgentAfterSetup` for the bundled-agent
   * flows, `createCore`'s `setupDone` for teams). */
  private spawnSetupSession(params: {
    scripts: SetupScript[];
    untrustedCount: number;
    worktree: {
      id: string;
      repoPath: string;
      worktreePath: string;
      branch: string;
      baseBranch: string;
      parentWorktree: string;
    };
    bash: string;
    cols: number;
    rows: number;
  }): { info: SessionInfo; exited: Promise<number | null> } {
    const { worktree } = params;
    const body = buildSetupBody(params.scripts, params.untrustedCount);
    const env: Record<string, string> = {
      MOIDE_WORKTREE_PATH: worktree.worktreePath,
      MOIDE_REPO_PATH: worktree.repoPath,
      MOIDE_BRANCH: worktree.branch,
      MOIDE_BASE_BRANCH: worktree.baseBranch,
      MOIDE_PARENT_WORKTREE: worktree.parentWorktree,
      MOIDE_WORKSPACE_ID: worktree.id,
    };
    return this.sessionManager.spawnCommand({
      command: params.bash,
      args: ['-lc', body],
      cwd: worktree.worktreePath,
      env,
      title: 'setup',
      // Metadata only: the setup session is a plain shell, so it groups under
      // the worktree by cwd like any other session.
      adapterId: 'shell',
      cols: params.cols,
      rows: params.rows,
    });
  }

  /** Wires the post-success agent launch after a setup session. On exit 0
   * the recorded agent is launched and broadcast as a normal
   * `session.created` (the UI surfaces it in the focused pane); on any other
   * exit nothing launches — the worktree and its setup logs stay for the
   * user to inspect and re-run. */
  private launchAgentAfterSetup(
    exited: Promise<number | null>,
    launch: { adapterId: string; cwd: string; name?: string; cols: number; rows: number },
  ): void {
    void exited.then((code) => {
      if (code !== 0) return; // keep worktree + logs; user re-runs
      this.sessionManager
        .create({
          adapterId: launch.adapterId,
          cwd: launch.cwd,
          name: launch.name,
          cols: launch.cols,
          rows: launch.rows,
        })
        .then((agent) =>
          this.broadcastAll({ type: 'session.created', requestId: randomUUID(), session: agent }),
        )
        .catch((err) =>
          console.error('[workspace-manager] agent launch after setup failed:', err),
        );
    });
  }

  async sync(workspaceId: string): Promise<SyncResult> {
    const managed = this.mustGet(workspaceId);
    const bin = await this.requireGitBinary();
    const remote = this.getGitSettings().defaultRemote ?? 'origin';
    const result = await git.rebaseOntoBase(bin, managed.info.worktreePath, managed.info.baseBranch, remote);
    managed.info = await this.refreshStatus(bin, managed.info);
    this.broadcastAll({ type: 'workspace.updated', workspace: managed.info });
    return {
      ok: result.ok,
      ahead: managed.info.ahead ?? 0,
      behind: managed.info.behind ?? 0,
      dirty: managed.info.dirty ?? false,
      conflicts: result.conflicts,
    };
  }

  /** Kills every session currently living in the worktree (however many —
   * zero, one, or many), then removes it. Removal itself is never forced: a
   * dirty or mid-rebase worktree blocks with a clear error rather than risk
   * discarding work. */
  async remove(workspaceId: string): Promise<void> {
    const managed = this.mustGet(workspaceId);
    const bin = await this.requireGitBinary();
    const worktreePath = managed.info.worktreePath;

    this.removingWorktreePaths.add(worktreePath);
    try {
      const linked = this.sessionManager.list().filter((s) => s.cwd === worktreePath);
      const running = linked.filter((s) => s.status === 'running');
      for (const s of running) {
        try {
          this.sessionManager.kill(s.id);
        } catch {
          // already gone — proceed to waiting on it anyway (no-op)
        }
      }
      // allSettled, not all: one stuck/erroring session must not abort
      // teardown for the rest, or leave the worktree removal unattempted.
      await Promise.allSettled(running.map((s) => this.sessionManager.waitForExit(s.id, KILL_WAIT_MS)));

      try {
        await git.worktreeRemove(bin, managed.info.repoPath, worktreePath);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new WorkspaceError(
          'worktree_remove_failed',
          `Can't remove workspace — resolve uncommitted changes or an in-progress rebase in ${worktreePath} first. (${detail})`,
        );
      }

      if (this.getGitSettings().deleteBranchOnRemove) {
        // Best-effort, safe delete only (`git branch -d`) — an unmerged
        // branch throws and is left alone rather than force-deleted; this
        // never blocks or fails the workspace removal that already
        // succeeded above.
        await git.deleteBranch(bin, managed.info.repoPath, managed.info.branch).catch(() => {});
      }

      // Worktree is gone — clean up the now-exited session entries too
      // (best effort: a stuck process past the wait timeout would make one
      // of these throw, which shouldn't block the rest or the workspace
      // removal that already succeeded).
      for (const s of linked) {
        try {
          this.sessionManager.remove(s.id);
        } catch {
          // ignore — leaves a harmless exited entry in SessionManager's list
        }
      }
    } finally {
      this.removingWorktreePaths.delete(worktreePath);
    }

    this.workspaces.delete(workspaceId);
    this.persist();
    this.broadcastAll({ type: 'workspace.removed', workspaceId });
  }

  /** Background sweep driven by `Settings.git.autoSyncIntervalMinutes` (see
   * the timer in `index.ts`) — fetches+rebases every workspace that isn't
   * already dirty or mid-rebase, best-effort per workspace (one failure
   * never stops the sweep). Reuses `sync()` itself, so the UI sees the same
   * `workspace.updated` broadcasts a manual "Sync" click would produce. */
  async autoSyncAll(): Promise<void> {
    for (const managed of [...this.workspaces.values()]) {
      if (managed.info.dirty || managed.info.rebasing) continue;
      try {
        await this.sync(managed.info.id);
      } catch (err) {
        console.warn(`[workspace-manager] auto-sync failed for workspace ${managed.info.id}:`, err);
      }
    }
  }

  private async refreshStatus(bin: string, info: WorkspaceInfo): Promise<WorkspaceInfo> {
    const rebasing = await git.isRebasing(bin, info.worktreePath).catch(() => false);
    if (rebasing) {
      const conflicts = await git.conflictedFiles(bin, info.worktreePath).catch(() => []);
      return { ...info, rebasing: true, conflicts };
    }
    try {
      const remote = this.getGitSettings().defaultRemote ?? 'origin';
      const target = await git.resolveSyncTarget(bin, info.worktreePath, info.baseBranch, remote);
      const [{ ahead, behind }, dirty] = await Promise.all([
        git.aheadBehind(bin, info.worktreePath, target),
        git.isDirty(bin, info.worktreePath),
      ]);
      return { ...info, ahead, behind, dirty, rebasing: false, conflicts: [] };
    } catch {
      return { ...info, ahead: null, behind: null, dirty: null, rebasing: false, conflicts: [] };
    }
  }

  private persist(): void {
    const entries: PersistedWorkspace[] = this.list().map((w) => ({
      id: w.id,
      repoPath: w.repoPath,
      worktreePath: w.worktreePath,
      branch: w.branch,
      baseBranch: w.baseBranch,
      parentWorkspaceId: w.parentWorkspaceId,
      adapterId: w.adapterId,
      createdAt: w.createdAt,
    }));
    writeJsonFile(workspacesFilePath(), entries);
  }

  private async requireGitBinary(): Promise<string> {
    if (this.gitBinary === undefined) {
      this.gitBinary = await git.resolveGitBinary();
    }
    if (!this.gitBinary) {
      throw new WorkspaceError('git_not_found', 'git binary not found on PATH.');
    }
    return this.gitBinary;
  }

  private mustGet(workspaceId: string): ManagedWorkspace {
    const managed = this.workspaces.get(workspaceId);
    if (!managed) {
      throw new WorkspaceError('workspace_not_found', `Workspace not found: ${workspaceId}`);
    }
    return managed;
  }
}

// ---------------------------------------------------------------------------
// Setup-script helpers (module-level — no instance state)
// ---------------------------------------------------------------------------

/** Expands one configured setup entry into concrete script files: `~` is
 * expanded, a relative path is resolved against `repoPath`, a directory
 * yields its sorted `*.sh` children, a file yields itself, and anything
 * missing yields nothing. Paths are canonicalized so dedup is exact. */
function expandScriptEntry(rawPath: string, repoPath: string): string[] {
  const expanded = expandHome(rawPath.trim());
  if (!expanded) return [];
  const abs = path.isAbsolute(expanded) ? expanded : path.join(repoPath, expanded);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(abs);
  } catch {
    return [];
  }
  if (stat.isDirectory()) return sortedShFiles(abs);
  if (stat.isFile()) return [safeRealpath(abs)];
  return [];
}

/** Committed setup scripts for a repo: `.moide/setup.d/*.sh` (sorted) followed
 * by `.moide/setup.sh`, all canonicalized. */
function committedScriptFiles(repoPath: string): string[] {
  const files = sortedShFiles(path.join(repoPath, '.moide', 'setup.d'));
  const single = path.join(repoPath, '.moide', 'setup.sh');
  try {
    if (fs.statSync(single).isFile()) files.push(safeRealpath(single));
  } catch {
    // no single-file setup script — fine
  }
  return files;
}

/** Sorted, canonicalized `*.sh` files directly inside `dir` — empty if `dir`
 * isn't a readable directory. */
function sortedShFiles(dir: string): string[] {
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return entries
    .filter((n) => n.endsWith('.sh'))
    .sort()
    .map((n) => safeRealpath(path.join(dir, n)));
}

/** Builds the `bash -lc` body that runs the resolved scripts in order,
 * stopping at the first failure (chained with `&&`, so a non-zero exit
 * short-circuits and the session's exit code is non-zero). Each script is
 * run directly when executable (honoring its shebang) or via `bash`
 * otherwise. A leading notice reports any committed scripts skipped for lack
 * of trust. `printf` returns 0, so notices/headers never break the chain. */
function buildSetupBody(scripts: SetupScript[], untrustedCount: number): string {
  const parts: string[] = [];
  if (untrustedCount > 0) {
    parts.push(
      `printf '\\033[33m⚠ %s committed .moide setup script(s) skipped — repo not trusted\\033[0m\\n' ${shSingleQuote(String(untrustedCount))}`,
    );
  }
  for (const s of scripts) {
    const q = shSingleQuote(s.path);
    parts.push(`printf '\\n\\033[1m▶ setup: %s\\033[0m\\n' ${q}`);
    parts.push(`if [ -x ${q} ]; then ${q}; else bash ${q}; fi`);
  }
  parts.push(`printf '\\n\\033[32m✓ setup complete\\033[0m\\n'`);
  return parts.join(' && ');
}

/** The bash binary used to run setup scripts — `bash` on the PATH for
 * Unix/macOS, or a Git-for-Windows bash if one is installed. `null` when none
 * is found (setup then no-ops with a warning and the agent launches directly). */
function resolveBash(): string | null {
  if (process.platform !== 'win32') return 'bash';
  const candidates = [
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}
