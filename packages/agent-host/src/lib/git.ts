import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';

const execFileP = promisify(execFile);

/** Silences an interactive credential prompt so a missing/expired auth
 * never hangs the daemon on `fetch`. */
const NO_PROMPT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0' };

const CONFLICT_PREFIXES = ['UU ', 'AA ', 'DD ', 'AU ', 'UA ', 'UD ', 'DU '];

/**
 * Resolves the `git` binary cross-platform: `which`/`where` on the daemon's
 * PATH, then known install paths (GUI apps can inherit a shorter PATH than
 * a terminal shell — same reasoning as `claude-code.ts`'s adapter).
 */
export async function resolveGitBinary(): Promise<string | null> {
  const finder = process.platform === 'win32' ? 'where' : 'which';
  try {
    const { stdout } = await execFileP(finder, ['git'], { timeout: 4000 });
    const first = stdout.split(/\r?\n/).find((l) => l.trim().length > 0);
    if (first) return first.trim();
  } catch {
    // falls through to the known-path fallbacks
  }

  const candidates =
    process.platform === 'win32'
      ? ['C:\\Program Files\\Git\\cmd\\git.exe']
      : ['/usr/bin/git', '/opt/homebrew/bin/git', '/usr/local/bin/git'];

  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // try the next one
    }
  }
  return null;
}

export async function isGitRepo(bin: string, repoPath: string): Promise<boolean> {
  try {
    await execFileP(bin, ['-C', repoPath, 'rev-parse', '--is-inside-work-tree'], { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

/** `git init` + an initial empty commit — a fresh repo has no commits and
 * no branches yet, and `worktree add` needs a valid base ref, so init alone
 * isn't enough to make a subsequent `workspace.create` work. */
export async function initRepo(bin: string, repoPath: string): Promise<void> {
  await execFileP(bin, ['-C', repoPath, 'init'], { timeout: 10_000 });
  await execFileP(bin, ['-C', repoPath, 'commit', '--allow-empty', '-m', 'Initial commit'], {
    timeout: 10_000,
  });
}

export async function currentBranch(bin: string, repoPath: string): Promise<string> {
  const { stdout } = await execFileP(
    bin,
    ['-C', repoPath, 'rev-parse', '--abbrev-ref', 'HEAD'],
    { timeout: 5000 },
  );
  return stdout.trim();
}

/** Local branch names, for the base-branch picker in the create-workspace
 * form. Newest-committed first (`-committerdate`) so the branch someone was
 * probably just working on shows up near the top. */
export async function listBranches(bin: string, repoPath: string): Promise<string[]> {
  const { stdout } = await execFileP(
    bin,
    ['-C', repoPath, 'branch', '--format=%(refname:short)', '--sort=-committerdate'],
    { timeout: 5000 },
  );
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * Safe delete only (`git branch -d`, never `-D`) — an unmerged branch makes
 * this throw rather than silently discard commits; callers treat it as
 * best-effort (see `WorkspaceManager.remove`'s `deleteBranchOnRemove`).
 */
export async function deleteBranch(bin: string, repoPath: string, branch: string): Promise<void> {
  await execFileP(bin, ['-C', repoPath, 'branch', '-d', branch], { timeout: 10_000 });
}

export async function branchExists(bin: string, repoPath: string, branch: string): Promise<boolean> {
  try {
    await execFileP(
      bin,
      ['-C', repoPath, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`],
      { timeout: 5000 },
    );
    return true;
  } catch {
    return false;
  }
}

/** True if `ref` resolves to an actual commit (a branch, tag, remote ref, or
 * raw sha) — i.e. something `worktree add -b <new> <path> <ref>` can branch
 * off. Used to reject a missing base branch with a clear message up front
 * instead of letting git fail with a raw "invalid reference" dump. */
export async function refExists(bin: string, repoPath: string, ref: string): Promise<boolean> {
  try {
    await execFileP(
      bin,
      ['-C', repoPath, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`],
      { timeout: 5000 },
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Creates the worktree. If `branch` already exists (e.g. a workspace was
 * removed and re-created against the same branch — worktree removal never
 * deletes the branch itself), checks it out instead of failing with
 * "branch already exists".
 */
export async function worktreeAdd(
  bin: string,
  repoPath: string,
  branch: string,
  worktreePath: string,
  baseBranch: string,
): Promise<void> {
  // worktreePath now always lives under `<repoPath>/.worktrees/`, nested
  // under its parent's own directory for a child workspace — make sure the
  // parent directories exist regardless of git's own directory-creation
  // behavior for a brand-new multi-level nested path.
  fs.mkdirSync(path.dirname(worktreePath), { recursive: true });
  const args = (await branchExists(bin, repoPath, branch))
    ? ['-C', repoPath, 'worktree', 'add', worktreePath, branch]
    : ['-C', repoPath, 'worktree', 'add', '-b', branch, worktreePath, baseBranch];
  await execFileP(bin, args, { timeout: 20_000 });
}

/** Local-only ignore (never touches the user's committed `.gitignore`) so
 * app-internal dirs living inside the repo's own working tree don't clutter
 * `git status` — `.worktrees/` in the main repo, and `.moide/` (gate markers)
 * inside every worktree so markers never dirty the team diff. Best-effort: a
 * bare repo with no `.git/info` directory, or any other read/write failure,
 * shouldn't block worktree creation. Idempotent per entry. */
export async function ensureWorktreesIgnored(repoPath: string): Promise<void> {
  try {
    const excludePath = path.join(repoPath, '.git', 'info', 'exclude');
    const current = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, 'utf8') : '';
    const lines = current.split(/\r?\n/).map((line) => line.trim());
    const missing = ['.worktrees/', '.moide/'].filter((entry) => !lines.includes(entry));
    if (missing.length === 0) return;
    fs.mkdirSync(path.dirname(excludePath), { recursive: true });
    const prefix = current.length > 0 && !current.endsWith('\n') ? '\n' : '';
    fs.appendFileSync(excludePath, `${prefix}${missing.join('\n')}\n`);
  } catch {
    // best-effort
  }
}

/**
 * No `--force`: git already refuses to remove a dirty or mid-rebase
 * worktree without it, and that's the guard we want — surfacing the
 * failure beats silently discarding uncommitted work.
 */
export async function worktreeRemove(
  bin: string,
  repoPath: string,
  worktreePath: string,
): Promise<void> {
  await execFileP(bin, ['-C', repoPath, 'worktree', 'remove', worktreePath], { timeout: 20_000 });
}

/** The real set of worktree paths git currently knows about for `repoPath`
 * — used on daemon startup to reconcile persisted workspaces against what
 * actually still exists (a worktree can be deleted outside the app while
 * the daemon is down). */
export async function listWorktreePaths(bin: string, repoPath: string): Promise<Set<string>> {
  const { stdout } = await execFileP(
    bin,
    ['-C', repoPath, 'worktree', 'list', '--porcelain'],
    { timeout: 10_000 },
  );
  const paths = new Set<string>();
  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) paths.add(line.slice('worktree '.length).trim());
  }
  return paths;
}

/**
 * Finds the worktree (if any) that already has `branch` checked out —
 * including the repo's own root worktree, which is the common case (a repo's
 * default branch is normally checked out there). Git refuses to check out a
 * branch that's already checked out anywhere else, and the raw error for
 * that is an opaque multi-line git stack trace — callers use this to catch
 * the case ahead of time and surface a clear message instead.
 */
export async function findWorktreeForBranch(
  bin: string,
  repoPath: string,
  branch: string,
): Promise<string | null> {
  const { stdout } = await execFileP(
    bin,
    ['-C', repoPath, 'worktree', 'list', '--porcelain'],
    { timeout: 10_000 },
  );
  const target = `refs/heads/${branch}`;
  let currentPath: string | null = null;
  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) {
      currentPath = line.slice('worktree '.length).trim();
    } else if (line.startsWith('branch ') && line.slice('branch '.length).trim() === target) {
      return currentPath;
    }
  }
  return null;
}

/** Best-effort — a repo with no remote, or offline, just falls through to
 * comparing local branches. Never throws. */
export async function fetchQuiet(bin: string, worktreePath: string): Promise<boolean> {
  try {
    await execFileP(bin, ['-C', worktreePath, 'fetch', '--quiet', '--no-progress'], {
      timeout: 30_000,
      env: NO_PROMPT_ENV,
    });
    return true;
  } catch {
    return false;
  }
}

async function gitDir(bin: string, worktreePath: string): Promise<string | null> {
  try {
    const { stdout } = await execFileP(bin, ['-C', worktreePath, 'rev-parse', '--git-dir'], {
      timeout: 5000,
    });
    const dir = stdout.trim();
    return path.isAbsolute(dir) ? dir : path.join(worktreePath, dir);
  } catch {
    return null;
  }
}

/** Cheap fs check (worktree git-dirs live under the main repo's
 * `.git/worktrees/<name>/`) — no shell-out needed for the common case. */
export async function isRebasing(bin: string, worktreePath: string): Promise<boolean> {
  const dir = await gitDir(bin, worktreePath);
  if (!dir) return false;
  return (
    fs.existsSync(path.join(dir, 'rebase-merge')) || fs.existsSync(path.join(dir, 'rebase-apply'))
  );
}

/**
 * `git fetch` updates remote-tracking refs, not the local `baseBranch`
 * itself — and `baseBranch` is normally checked out in the repo's root
 * worktree, which git won't let fetch update anyway. Resolve the actual
 * ref to compare/rebase against: configured upstream, then `<remote>/<base>`
 * (meaningful once fetched), then the plain local branch for repos with no
 * matching remote at all. Ahead/behind and the rebase target must always
 * agree on this same resolved ref. `remote` defaults to `origin` — see
 * `GitSettings.defaultRemote` in `@moide/protocol` for how a caller
 * overrides it.
 */
export async function resolveSyncTarget(
  bin: string,
  worktreePath: string,
  baseBranch: string,
  remote = 'origin',
): Promise<string> {
  const upstream = `${baseBranch}@{upstream}`;
  try {
    await execFileP(bin, ['-C', worktreePath, 'rev-parse', '--verify', '--quiet', upstream], {
      timeout: 5000,
    });
    return upstream;
  } catch {
    // no configured upstream — fall through
  }
  try {
    await execFileP(
      bin,
      ['-C', worktreePath, 'rev-parse', '--verify', '--quiet', `${remote}/${baseBranch}`],
      { timeout: 5000 },
    );
    return `${remote}/${baseBranch}`;
  } catch {
    // no matching remote-tracking branch there — fall back to local
  }
  return baseBranch;
}

export async function aheadBehind(
  bin: string,
  worktreePath: string,
  target: string,
): Promise<{ ahead: number; behind: number }> {
  const { stdout } = await execFileP(
    bin,
    ['-C', worktreePath, 'rev-list', '--left-right', '--count', `${target}...HEAD`],
    { timeout: 5000 },
  );
  const [behind, ahead] = stdout.trim().split(/\s+/).map(Number);
  return { ahead: ahead || 0, behind: behind || 0 };
}

export async function isDirty(bin: string, worktreePath: string): Promise<boolean> {
  const { stdout } = await execFileP(bin, ['-C', worktreePath, 'status', '--porcelain'], {
    timeout: 5000,
  });
  return stdout.trim().length > 0;
}

export async function conflictedFiles(bin: string, worktreePath: string): Promise<string[]> {
  const { stdout } = await execFileP(bin, ['-C', worktreePath, 'status', '--porcelain'], {
    timeout: 5000,
  });
  return stdout
    .split(/\r?\n/)
    .filter((line) => CONFLICT_PREFIXES.some((prefix) => line.startsWith(prefix)))
    .map((line) => line.slice(3).trim());
}

export interface RebaseResult {
  ok: boolean;
  conflicts: string[];
}

/**
 * Fetches then rebases onto the resolved sync target. On conflict, the
 * rebase is left in progress — never auto-aborted — and the conflicted
 * file list is returned so the user can resolve it via a normal shell
 * session (`git rebase --continue`/`--abort`) in that same worktree. If a
 * rebase is already in progress, short-circuits with the current conflict
 * list instead of firing a second (doomed) rebase.
 */
export async function rebaseOntoBase(
  bin: string,
  worktreePath: string,
  baseBranch: string,
  remote = 'origin',
): Promise<RebaseResult> {
  if (await isRebasing(bin, worktreePath)) {
    return { ok: false, conflicts: await conflictedFiles(bin, worktreePath) };
  }
  await fetchQuiet(bin, worktreePath);
  const target = await resolveSyncTarget(bin, worktreePath, baseBranch, remote);
  try {
    await execFileP(bin, ['-C', worktreePath, 'rebase', target], { timeout: 30_000 });
    return { ok: true, conflicts: [] };
  } catch {
    return { ok: false, conflicts: await conflictedFiles(bin, worktreePath) };
  }
}

export type MergeResult = { ok: true } | { ok: false; reason: string };

/**
 * Merges `teamBranch` into `baseBranch` in the main repo with a real merge
 * commit (`--no-ff --no-edit`) — never `--force`, never a fast-forward that
 * would hide the team's history. Safe by construction: guards a dirty tree or
 * an in-progress rebase up front, and on ANY conflict/error aborts the
 * half-merge (`git merge --abort`) to restore the working tree before
 * returning `{ ok:false, reason }`. Never throws.
 *
 * Runs against `repoPath` (the main repo), which must have `baseBranch`
 * checked out — the daemon's team branches live in worktrees, so base is the
 * root worktree's branch. Precondition assembly (e.g. "nobody working") is
 * left to the caller; this fn only guarantees it won't corrupt the repo.
 */
export async function mergeTeamBranch(
  bin: string,
  repoPath: string,
  teamBranch: string,
  baseBranch: string,
): Promise<MergeResult> {
  try {
    if (!(await refExists(bin, repoPath, teamBranch))) {
      return { ok: false, reason: `team branch not found: ${teamBranch}` };
    }
    if (!(await refExists(bin, repoPath, baseBranch))) {
      return { ok: false, reason: `base branch not found: ${baseBranch}` };
    }
    if (await isRebasing(bin, repoPath)) {
      return { ok: false, reason: 'a rebase is already in progress in the repo' };
    }
    if (await isDirty(bin, repoPath)) {
      return { ok: false, reason: 'the repo working tree has uncommitted changes' };
    }

    const current = await currentBranch(bin, repoPath);
    if (current !== baseBranch) {
      try {
        await execFileP(bin, ['-C', repoPath, 'checkout', baseBranch], { timeout: 20_000 });
      } catch (err) {
        return { ok: false, reason: `could not checkout ${baseBranch}: ${errText(err)}` };
      }
    }

    try {
      await execFileP(
        bin,
        ['-C', repoPath, 'merge', '--no-ff', '--no-edit', teamBranch],
        { timeout: 30_000 },
      );
      return { ok: true };
    } catch (err) {
      // Restore the tree: undo the half-merge so the repo is left clean.
      try {
        await execFileP(bin, ['-C', repoPath, 'merge', '--abort'], { timeout: 20_000 });
      } catch {
        // best-effort — if there was nothing to abort, git errors harmlessly
      }
      const conflicts = await conflictedFiles(bin, repoPath);
      const detail = conflicts.length > 0 ? `conflicts: ${conflicts.join(', ')}` : errText(err);
      return { ok: false, reason: `merge failed (${detail})` };
    }
  } catch (err) {
    return { ok: false, reason: errText(err) };
  }
}

function errText(err: unknown): string {
  if (err && typeof err === 'object' && 'stderr' in err) {
    const stderr = String((err as { stderr?: unknown }).stderr ?? '').trim();
    if (stderr.length > 0) return stderr;
  }
  return err instanceof Error ? err.message : String(err);
}
