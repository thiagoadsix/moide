import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentAdapter } from '@moide/adapters';
import { slugBranch, type GitSettings, type SessionInfo, type WorkspaceInfo } from '@moide/protocol';
import { readJsonFile, workspacesFilePath, writeJsonFile } from './config.js';
import * as git from './git.js';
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
  createdAt: number;
}

export interface SyncResult {
  ok: boolean;
  ahead: number;
  behind: number;
  dirty: boolean;
  conflicts: string[];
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

  async create(opts: {
    repoPath: string;
    branch: string;
    baseBranch?: string;
    parentWorkspaceId?: string;
    adapterId: string;
    /** Name for the bundled initial session — see `SessionManager.create`. */
    name?: string;
    cols: number;
    rows: number;
  }): Promise<{ workspace: WorkspaceInfo; session: SessionInfo }> {
    const adapter = this.adapters.get(opts.adapterId);
    if (!adapter) {
      throw new WorkspaceError('adapter_not_found', `Unknown adapter: ${opts.adapterId}`);
    }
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

    let session: SessionInfo;
    try {
      session = await this.sessionManager.create({
        adapterId: opts.adapterId,
        cwd: worktreePath,
        name: opts.name,
        cols: opts.cols,
        rows: opts.rows,
      });
    } catch (err) {
      // A bad adapter/launch failure should never leave an orphaned worktree.
      await git.worktreeRemove(bin, repoPath, worktreePath).catch(() => {});
      throw err;
    }

    const id = randomUUID();
    const info = await this.refreshStatus(bin, {
      id,
      repoPath,
      worktreePath,
      branch,
      baseBranch,
      parentWorkspaceId,
      ahead: null,
      behind: null,
      dirty: null,
      rebasing: false,
      conflicts: [],
      createdAt: Date.now(),
    });

    this.workspaces.set(id, { info });
    this.persist();
    return { workspace: info, session };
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
