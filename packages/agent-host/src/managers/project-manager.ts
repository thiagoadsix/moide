import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type { ProjectInfo } from '@moide/protocol';
import { projectsFilePath, readJsonFile, writeJsonFile } from '../lib/config.js';
import type { Subscriber } from './session-manager.js';

export class ProjectError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ProjectError';
  }
}

/**
 * A repo pinned in the sidebar's "Projects" grouping — persists
 * independently of `WorkspaceManager` (no workspace needed to pin a repo,
 * and removing every workspace of a repo doesn't unpin it). Doesn't import
 * `WorkspaceManager` — that would create a cycle, since workspace creation
 * needs to auto-pin a project. `hasWorkspacesForRepo` is a plain callback
 * instead, same closure-injection style `index.ts` already uses for
 * `broadcastAll`.
 */
export class ProjectManager {
  private projects: Map<string, ProjectInfo>;

  constructor(
    private hasWorkspacesForRepo: (repoPath: string) => boolean,
    private broadcastAll: Subscriber,
  ) {
    const loaded = readJsonFile<ProjectInfo[]>(projectsFilePath(), []);
    // Drop pins whose repo no longer exists on disk — cheap fs check, no
    // git needed (a project doesn't require the repo to still be a valid
    // git repo, just present, since re-adding it later is one click away).
    // Normalize `setupScripts` for entries written before that field existed,
    // so every in-memory `ProjectInfo` the daemon broadcasts is schema-valid.
    this.projects = new Map(
      loaded
        .filter((p) => fs.existsSync(p.repoPath))
        .map((p) => [p.id, { ...p, setupScripts: p.setupScripts ?? [] }]),
    );
  }

  list(): ProjectInfo[] {
    return [...this.projects.values()];
  }

  private findByRepoPath(repoPath: string): ProjectInfo | undefined {
    return [...this.projects.values()].find((p) => p.repoPath === repoPath);
  }

  /** Resolves symlinks (e.g. macOS's `/tmp` -> `/private/tmp`) so a
   * project's `repoPath` always matches byte-for-byte the canonical
   * `repoPath` `WorkspaceManager` stores on its workspaces (it resolves the
   * same way at creation time) — otherwise `hasWorkspacesForRepo` and the
   * client-side project/workspace grouping would silently mismatch. */
  private resolvePath(repoPath: string): string {
    const trimmed = repoPath.trim();
    if (!trimmed) {
      throw new ProjectError('invalid_path', 'Repository path is required.');
    }
    if (!fs.existsSync(trimmed)) {
      throw new ProjectError('invalid_path', `Path does not exist: ${trimmed}`);
    }
    return fs.realpathSync(trimmed);
  }

  private create(repoPath: string): ProjectInfo {
    const project: ProjectInfo = {
      id: randomUUID(),
      repoPath,
      name: repoPath.split(/[\\/]/).filter(Boolean).pop() ?? repoPath,
      setupScripts: [],
      createdAt: Date.now(),
    };
    this.projects.set(project.id, project);
    this.persist();
    return project;
  }

  /** Per-project setup script paths for a repo, matched by canonical path —
   * empty when the repo isn't pinned as a project. Consumed by
   * `WorkspaceManager.resolveSetup`. */
  getSetup(repoPath: string): string[] {
    return this.findByRepoPath(repoPath)?.setupScripts ?? [];
  }

  /** Replaces a project's setup script paths and broadcasts `project.updated`
   * (blank entries trimmed out). */
  setSetup(projectId: string, scripts: string[]): void {
    const project = this.projects.get(projectId);
    if (!project) {
      throw new ProjectError('project_not_found', `Project not found: ${projectId}`);
    }
    const cleaned = scripts.map((s) => s.trim()).filter(Boolean);
    const updated: ProjectInfo = { ...project, setupScripts: cleaned };
    this.projects.set(projectId, updated);
    this.persist();
    this.broadcastAll({ type: 'project.updated', project: updated });
  }

  /** Explicit "Add project" action — idempotent (returns the existing pin
   * if already added). The caller (`server.ts`) sends the direct reply, so
   * this never broadcasts on its own. */
  add(repoPath: string): ProjectInfo {
    const resolved = this.resolvePath(repoPath);
    return this.findByRepoPath(resolved) ?? this.create(resolved);
  }

  /** Best-effort auto-pin used right after a workspace is created against a
   * repo that isn't pinned yet. There's no direct request/reply to piggyback
   * on here (the client only asked to create a workspace), so a *newly*
   * created pin is broadcast to every connection; an already-pinned repo is
   * a silent no-op. A bad/empty path should never surface as a
   * workspace-creation failure. */
  ensure(repoPath: string): void {
    try {
      const resolved = this.resolvePath(repoPath);
      if (this.findByRepoPath(resolved)) return;
      const project = this.create(resolved);
      this.broadcastAll({ type: 'project.added', project });
    } catch {
      // best-effort
    }
  }

  remove(projectId: string): void {
    const project = this.projects.get(projectId);
    if (!project) {
      throw new ProjectError('project_not_found', `Project not found: ${projectId}`);
    }
    if (this.hasWorkspacesForRepo(project.repoPath)) {
      throw new ProjectError(
        'project_has_workspaces',
        "Can't remove — this project still has workspaces. Remove them first.",
      );
    }
    this.projects.delete(projectId);
    this.persist();
    this.broadcastAll({ type: 'project.removed', projectId });
  }

  private persist(): void {
    writeJsonFile(projectsFilePath(), this.list());
  }
}
