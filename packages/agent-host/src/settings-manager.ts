import type { AppSettings } from '@moide/protocol';
import { readJsonFile, settingsFilePath, writeJsonFile } from './config.js';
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
}
