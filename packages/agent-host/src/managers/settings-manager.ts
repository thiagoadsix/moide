import { DEFAULT_CONTEXT_INDICATOR_FIELDS, type AppSettings } from '@moide/protocol';
import { readJsonFile, settingsFilePath, writeJsonFile } from '../lib/config.js';
import type { Subscriber } from './session-manager.js';

const DEFAULT_SETTINGS: AppSettings = {
  git: {
    defaultBaseBranch: null,
    deleteBranchOnRemove: false,
    defaultRemote: null,
    worktreesDir: null,
    autoSyncIntervalMinutes: null,
  },
  adapterLaunchOptions: {},
  worktreeSetup: [],
  setupTrust: {},
  onboarding: { completedTours: {} },
  contextIndicator: { enabled: false, fields: DEFAULT_CONTEXT_INDICATOR_FIELDS },
  /** 'auto' = detect tmux at boot (Unix) and use it when available; 'pty' opts
   * out entirely. Mirrors the schema default so a settings.json written before
   * this field still parses to the same effective value. */
  backendPreference: 'auto',
  sessionHistory: { enabled: false },
  teamComposition: { maxWorkers: 5 },
  roleInstructions: {},
};

/**
 * The single persisted `settings.json` — unlike `WorkspaceManager`/
 * `ProjectManager` there's no collection here, just one object. `update`
 * takes the whole `AppSettings`, not a patch: the client always sends its
 * full, locally-merged copy (see `settings.update`'s doc comment in
 * `@moide/protocol`), so there's nothing to merge here and no risk of a
 * shallow patch silently dropping a nested field like one adapter's
 * `extraArgs` inside `adapterLaunchOptions`.
 */
export class SettingsManager {
  private settings: AppSettings;

  constructor(private broadcastAll: Subscriber) {
    this.settings = { ...DEFAULT_SETTINGS, ...readJsonFile<Partial<AppSettings>>(settingsFilePath(), {}) };
  }

  get(): AppSettings {
    return this.settings;
  }

  update(next: AppSettings): void {
    this.settings = next;
    writeJsonFile(settingsFilePath(), this.settings);
    this.broadcastAll({ type: 'settings.updated', settings: this.settings });
  }

  /** Whether the user has trusted `repoPath`'s committed `.moide/setup*`
   * scripts — keyed by the canonical (realpath) repo path the daemon stores
   * everywhere. */
  isRepoTrusted(repoPath: string): boolean {
    return this.settings.setupTrust[repoPath] === true;
  }

  /** Grants trust for a repo's committed setup scripts and persists +
   * broadcasts (same path as `update`, so every window learns of it) — a
   * no-op if already trusted. */
  trustRepo(repoPath: string): void {
    if (this.settings.setupTrust[repoPath] === true) return;
    this.update({
      ...this.settings,
      setupTrust: { ...this.settings.setupTrust, [repoPath]: true },
    });
  }
}
