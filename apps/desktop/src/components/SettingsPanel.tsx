import { useEffect, useRef, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { FolderOpen, Gauge, GitBranch, HelpCircle, Monitor, Moon, Plus, Settings as GeneralIcon, Sun, Terminal, X } from 'lucide-react';
import type {
  AdapterInfo,
  AdapterLaunchOptions,
  AppSettings,
  ContextIndicatorSettings,
  GitSettings,
  SettingsField,
  SettingsFieldOption,
} from '@moide/protocol';
import { CONTEXT_INDICATOR_FIELD_KEYS } from '@moide/protocol';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from './ui/alert-dialog';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';
import { ScrollArea } from './ui/scroll-area';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './ui/select';
import { useI18n } from '../i18n/I18nProvider';
import { LOCALES, type Locale } from '../i18n/translations';
import { useTheme, type ThemePreference } from '../theme/ThemeProvider';
import { TERMINAL_FONT_SIZES, useTerminalPrefs } from '../theme/TerminalPrefsProvider';
import { tours, useTour } from '../tours';
import { cn, ignoreComboboxOutsideInteraction } from '../lib/utils';

type BuiltinSection = 'general' | 'git' | 'contextIndicator' | 'help';

const BUILTIN_SECTIONS: { id: BuiltinSection; icon: typeof GeneralIcon }[] = [
  { id: 'general', icon: GeneralIcon },
  { id: 'git', icon: GitBranch },
  { id: 'contextIndicator', icon: Gauge },
  { id: 'help', icon: HelpCircle },
];

/** Fixed options for the global default-base-branch `Select` — this setting
 * isn't scoped to any one repo (see its hint copy), so there's no live repo
 * to pull real branches from; these cover essentially every convention. A
 * previously-saved value outside this list is preserved as an extra option
 * (see `GitSettingsSection`) so switching to a `Select` never drops it. */
const COMMON_BASE_BRANCHES = ['main', 'master', 'develop', 'trunk'];
/** Sentinel `Select` value standing in for "no explicit default → fall back
 * to whatever branch the repo currently has checked out" (persisted as
 * `null`). Radix `Select` needs a non-empty string per option. */
const CURRENT_BRANCH_VALUE = '__current__';

const THEME_OPTIONS: { value: ThemePreference; icon: typeof Monitor }[] = [
  { value: 'system', icon: Monitor },
  { value: 'light', icon: Sun },
  { value: 'dark', icon: Moon },
];

/** Short label per locale for the Language segmented control — mirrors the
 * Sidebar footer switcher (EN / PT) rather than spelling the language out. */
const LOCALE_LABELS: Record<Locale, string> = { en: 'EN', 'pt-BR': 'PT' };

/** Session-backend preference options for the segmented control. `auto` lets
 * the daemon detect tmux (falling back to pty); `pty` forces the portable pty
 * backend. Only read at daemon boot — the UI copy states a restart is needed. */
const BACKEND_PREFERENCE_OPTIONS: AppSettings['backendPreference'][] = ['auto', 'pty'];

/** Minutes between auto-sync sweeps — `null` disables it. Order matters:
 * least to most frequent, matching the segmented control's left-to-right
 * reading. */
const AUTO_SYNC_OPTIONS: { value: number | null; key: string }[] = [
  { value: null, key: 'off' },
  { value: 5, key: '5m' },
  { value: 15, key: '15m' },
  { value: 30, key: '30m' },
  { value: 60, key: '1h' },
];

const EMPTY_LAUNCH_OPTIONS: AdapterLaunchOptions = { options: {}, extraArgs: [] };

const navItemClass =
  'flex items-center gap-2 rounded-sm px-2 py-[7px] text-left text-[12.5px] font-medium text-muted-foreground enabled:hover:bg-sidebar-accent enabled:hover:text-foreground';

const rowLabelClass = 'block text-[12.5px] font-medium text-foreground';
const rowHintClass = 'block text-[11px] text-muted-foreground';
const segmentedGroupClass = 'flex flex-none gap-0.5 rounded-md border border-border bg-muted p-0.5';
const segmentedButtonClass =
  'rounded-[5px] px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors duration-[120ms] ease hover:text-foreground';

interface SettingsPanelProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  settings: AppSettings;
  /** Every detected adapter (Claude Code, shell, and whatever else gets
   * registered in `builtinAdapters` later) — a section only appears for one
   * that declares `settingsFields`, so `shell` (which declares none) never
   * gets an empty section. */
  adapters: AdapterInfo[];
  /** Gates the worktree-directory "Browse…" button — `@tauri-apps/plugin-dialog`
   * has no non-Tauri fallback, same reasoning as the "New workspace" form's
   * own browse buttons. */
  isTauri: boolean;
  onUpdateSettings(patch: Partial<AppSettings>): void;
}

export function SettingsPanel({
  open,
  onOpenChange,
  settings,
  adapters,
  isTauri,
  onUpdateSettings,
}: SettingsPanelProps) {
  const { t, locale, setLocale } = useI18n();
  const { preference, setPreference } = useTheme();
  const { fontSize, cursorBlink, setFontSize, setCursorBlink } = useTerminalPrefs();
  const [section, setSection] = useState<string>('general');

  const adaptersWithSettings = adapters.filter((a) => a.settingsFields.length > 0);
  const selectedAdapter = adaptersWithSettings.find((a) => a.id === section) ?? null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-[420px] w-full max-w-2xl flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl"
        onInteractOutside={ignoreComboboxOutsideInteraction}
      >
        <DialogHeader className="flex-none border-b border-border px-4 py-3">
          <DialogTitle>{t('settings.title')}</DialogTitle>
        </DialogHeader>

        <div className="flex min-h-0 flex-1">
          <nav className="flex w-40 flex-none flex-col gap-0.5 border-r border-border bg-sidebar p-2">
            {BUILTIN_SECTIONS.map(({ id, icon: Icon }) => (
              <button
                key={id}
                type="button"
                data-tour={`settings.section-${id}`}
                className={cn(navItemClass, section === id && 'bg-sidebar-accent text-foreground')}
                onClick={() => setSection(id)}
              >
                <Icon size={14} className="flex-none opacity-80" />
                {t(`settings.section.${id}`)}
              </button>
            ))}
            {adaptersWithSettings.map((adapter, index) => (
              <button
                key={adapter.id}
                type="button"
                data-tour={index === 0 ? 'settings.section-adapters' : undefined}
                className={cn(navItemClass, section === adapter.id && 'bg-sidebar-accent text-foreground')}
                onClick={() => setSection(adapter.id)}
              >
                <Terminal size={14} className="flex-none opacity-80" />
                {adapter.label}
              </button>
            ))}
          </nav>

          <ScrollArea className="min-h-0 min-w-0 flex-1">
            <div className="p-4">
              {section === 'general' ? (
                <div className="flex flex-col gap-4">
                  <div className="flex items-center justify-between gap-3 py-1.5">
                    <span className={rowLabelClass}>{t('settings.theme.label')}</span>
                    <div className={segmentedGroupClass}>
                      {THEME_OPTIONS.map(({ value, icon: Icon }) => (
                        <button
                          key={value}
                          type="button"
                          aria-label={t(`settings.theme.${value}`)}
                          aria-pressed={value === preference}
                          className={cn(
                            'flex size-6 items-center justify-center text-muted-foreground transition-colors duration-[120ms] ease hover:text-foreground',
                            'rounded-[5px]',
                            value === preference && 'bg-card text-foreground shadow-sm',
                          )}
                          onClick={() => setPreference(value)}
                        >
                          <Icon size={13} />
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-3 py-1.5">
                    <span className={rowLabelClass}>{t('settings.language.label')}</span>
                    <div className={segmentedGroupClass}>
                      {LOCALES.map((value) => (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={value === locale}
                          className={cn(
                            segmentedButtonClass,
                            'font-mono tracking-[0.05em]',
                            value === locale && 'bg-card text-foreground shadow-sm',
                          )}
                          onClick={() => setLocale(value)}
                        >
                          {LOCALE_LABELS[value]}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-3 py-1.5">
                    <div className="min-w-0">
                      <span className={rowLabelClass}>{t('settings.terminal.fontSize.label')}</span>
                      <span className={rowHintClass}>{t('settings.terminal.fontSize.hint')}</span>
                    </div>
                    <div className={segmentedGroupClass}>
                      {TERMINAL_FONT_SIZES.map((value) => (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={value === fontSize}
                          className={cn(
                            segmentedButtonClass,
                            'tabular-nums',
                            value === fontSize && 'bg-card text-foreground shadow-sm',
                          )}
                          onClick={() => setFontSize(value)}
                        >
                          {value}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-3 py-1.5">
                    <div className="min-w-0">
                      <span className={rowLabelClass}>{t('settings.terminal.cursorBlink.label')}</span>
                      <span className={rowHintClass}>{t('settings.terminal.cursorBlink.hint')}</span>
                    </div>
                    <Checkbox
                      checked={cursorBlink}
                      onCheckedChange={(checked) => setCursorBlink(checked === true)}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-3 py-1.5">
                    <div className="min-w-0">
                      <span className={rowLabelClass}>{t('settings.backend.label')}</span>
                      <span className={rowHintClass}>{t('settings.backend.hint')}</span>
                    </div>
                    <div className={segmentedGroupClass}>
                      {BACKEND_PREFERENCE_OPTIONS.map((value) => (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={value === settings.backendPreference}
                          className={cn(
                            segmentedButtonClass,
                            value === settings.backendPreference && 'bg-card text-foreground shadow-sm',
                          )}
                          onClick={() => onUpdateSettings({ backendPreference: value })}
                        >
                          {t(`settings.backend.option.${value}`)}
                        </button>
                      ))}
                    </div>
                  </div>

                  <WorktreeSetupSection
                    worktreeSetup={settings.worktreeSetup}
                    onChange={(worktreeSetup) => onUpdateSettings({ worktreeSetup })}
                  />
                </div>
              ) : null}

              {section === 'git' ? (
                <GitSettingsSection
                  git={settings.git}
                  isTauri={isTauri}
                  onChange={(git) => onUpdateSettings({ git })}
                />
              ) : null}

              {section === 'contextIndicator' ? (
                <ContextIndicatorSection
                  value={settings.contextIndicator}
                  onChange={(contextIndicator) => onUpdateSettings({ contextIndicator })}
                />
              ) : null}

              {section === 'help' ? <HelpSection /> : null}

              {selectedAdapter ? (
                <AdapterSettingsSection
                  key={selectedAdapter.id}
                  adapter={selectedAdapter}
                  launchOptions={settings.adapterLaunchOptions[selectedAdapter.id] ?? EMPTY_LAUNCH_OPTIONS}
                  onChange={(next) =>
                    onUpdateSettings({
                      adapterLaunchOptions: { ...settings.adapterLaunchOptions, [selectedAdapter.id]: next },
                    })
                  }
                />
              ) : null}
            </div>
          </ScrollArea>
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface ContextIndicatorSectionProps {
  value: ContextIndicatorSettings;
  onChange(next: ContextIndicatorSettings): void;
}

/**
 * Enable + field-select UI for the per-session usage badge. The enable toggle
 * mirrors the other `Checkbox` rows; the field list toggles membership in the
 * `fields` string[] (kept in `CONTEXT_INDICATOR_FIELD_KEYS` order regardless of
 * click order, so the badge and this list always agree). Field rows are dimmed
 * while the feature is off but stay editable, so the user can pre-configure.
 */
function ContextIndicatorSection({ value, onChange }: ContextIndicatorSectionProps) {
  const { t } = useI18n();

  const toggleField = (key: string, on: boolean) => {
    const next = on
      ? CONTEXT_INDICATOR_FIELD_KEYS.filter((k) => k === key || value.fields.includes(k))
      : value.fields.filter((k) => k !== key);
    onChange({ ...value, fields: next });
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3 py-1.5">
        <div className="min-w-0">
          <span className={rowLabelClass}>{t('settings.contextIndicator.enable.label')}</span>
          <span className={rowHintClass}>{t('settings.contextIndicator.enable.hint')}</span>
        </div>
        <Checkbox
          checked={value.enabled}
          onCheckedChange={(checked) => onChange({ ...value, enabled: checked === true })}
        />
      </div>

      <div className={cn('flex flex-col gap-1', !value.enabled && 'opacity-60')}>
        <span className={rowLabelClass}>{t('settings.contextIndicator.fields.label')}</span>
        <span className={cn(rowHintClass, 'mb-1')}>{t('settings.contextIndicator.fields.hint')}</span>
        {CONTEXT_INDICATOR_FIELD_KEYS.map((key) => (
          <label
            key={key}
            className="flex cursor-pointer items-center gap-2 rounded-sm px-1 py-1 hover:bg-sidebar-accent"
          >
            <Checkbox
              checked={value.fields.includes(key)}
              onCheckedChange={(checked) => toggleField(key, checked === true)}
            />
            <span className="text-[12.5px] text-foreground">
              {t(`settings.contextIndicator.field.${key}`)}
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}

interface WorktreeSetupSectionProps {
  worktreeSetup: string[];
  onChange(next: string[]): void;
}

/**
 * Editable list of worktree setup script paths (files or directories), run
 * right after every git worktree is created and before the agent launches.
 * Mirrors the git section's draft-on-blur pattern: typing edits a local draft
 * so it doesn't fire a daemon write per keystroke, committed on blur/Enter and
 * re-synced from the confirmed `worktreeSetup` prop once the `settings.updated`
 * broadcast comes back. Blank entries are trimmed out on commit.
 */
function WorktreeSetupSection({ worktreeSetup, onChange }: WorktreeSetupSectionProps) {
  const { t } = useI18n();

  const [draft, setDraft] = useState<string[]>(worktreeSetup);
  useEffect(() => setDraft(worktreeSetup), [worktreeSetup]);

  const commit = (next: string[]) => {
    const cleaned = next.map((entry) => entry.trim()).filter(Boolean);
    if (cleaned.join('\n') !== worktreeSetup.join('\n')) onChange(cleaned);
  };

  // Flush the still-uncommitted draft on unmount — the Settings dialog can be
  // closed while an input still has focus, and React skips onBlur during
  // unmount, so a blur-only commit would drop the typed value. Ref refreshed
  // each render so the cleanup sees the latest draft; commit is a no-op when
  // nothing changed.
  const flushRef = useRef(() => {});
  flushRef.current = () => commit(draft);
  useEffect(() => () => flushRef.current(), []);

  const updateEntry = (index: number, value: string) =>
    setDraft((prev) => prev.map((entry, i) => (i === index ? value : entry)));

  const removeEntry = (index: number) => {
    const next = draft.filter((_, i) => i !== index);
    setDraft(next);
    commit(next);
  };

  return (
    <div className="flex flex-col gap-2 py-1.5">
      <div className="min-w-0">
        <span className={rowLabelClass}>{t('settings.setup.label')}</span>
        <span className={rowHintClass}>{t('settings.setup.description')}</span>
      </div>
      <div className="flex flex-col gap-1.5">
        {draft.length === 0 ? (
          <p className={rowHintClass}>{t('settings.setup.empty')}</p>
        ) : (
          draft.map((entry, index) => (
            <div key={index} className="flex items-center gap-1">
              <Input
                type="text"
                className="h-7 flex-1 font-mono text-[12px]"
                value={entry}
                onChange={(e) => updateEntry(index, e.target.value)}
                onBlur={() => commit(draft)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter') return;
                  commit(draft);
                  e.currentTarget.blur();
                }}
                placeholder={t('settings.setup.placeholder')}
              />
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                title={t('settings.setup.remove')}
                aria-label={t('settings.setup.remove')}
                onClick={() => removeEntry(index)}
              >
                <X size={14} />
              </Button>
            </div>
          ))
        )}
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setDraft((prev) => [...prev, ''])}
          >
            <Plus size={14} />
            {t('settings.setup.add')}
          </Button>
        </div>
      </div>
    </div>
  );
}

interface GitSettingsSectionProps {
  git: GitSettings;
  isTauri: boolean;
  onChange(next: GitSettings): void;
}

function GitSettingsSection({ git, isTauri, onChange }: GitSettingsSectionProps) {
  const { t } = useI18n();

  // Local drafts so typing doesn't fire a daemon write per keystroke —
  // committed on blur/Enter, then re-synced from `git` (the daemon's
  // confirmed value) once the `settings.updated` broadcast comes back. The
  // default-base-branch field doesn't need this: it's a `Select` (a single
  // discrete pick, no per-keystroke churn), so it writes through immediately.
  const [defaultRemoteDraft, setDefaultRemoteDraft] = useState(git.defaultRemote ?? '');
  useEffect(() => setDefaultRemoteDraft(git.defaultRemote ?? ''), [git.defaultRemote]);

  const [worktreesDirDraft, setWorktreesDirDraft] = useState(git.worktreesDir ?? '');
  useEffect(() => setWorktreesDirDraft(git.worktreesDir ?? ''), [git.worktreesDir]);

  const commitDefaultRemote = () => onChange({ ...git, defaultRemote: defaultRemoteDraft.trim() || null });
  const commitWorktreesDir = () => onChange({ ...git, worktreesDir: worktreesDirDraft.trim() || null });

  // Flush any still-uncommitted text edit when this section unmounts — the
  // Settings dialog can be closed (Escape / X / backdrop) while an input is
  // still focused, and React doesn't fire the input's `onBlur` during
  // unmount, so a blur-only commit would silently drop the typed value.
  // Both git text drafts go through ONE `onChange` so the second doesn't
  // clobber the first via the stale `git` prop, and it only fires when a
  // draft actually differs (no redundant write on every dialog close). The
  // ref is refreshed each render so the cleanup sees the latest drafts.
  const flushRef = useRef(() => {});
  flushRef.current = () => {
    const nextRemote = defaultRemoteDraft.trim() || null;
    const nextWorktrees = worktreesDirDraft.trim() || null;
    if (nextRemote !== git.defaultRemote || nextWorktrees !== git.worktreesDir) {
      onChange({ ...git, defaultRemote: nextRemote, worktreesDir: nextWorktrees });
    }
  };
  useEffect(() => () => flushRef.current(), []);

  // Common branches plus any previously-saved custom value, so switching
  // from the old free-text combobox to this fixed Select never orphans a
  // value the user had already set (e.g. "production").
  const baseBranchOptions =
    git.defaultBaseBranch && !COMMON_BASE_BRANCHES.includes(git.defaultBaseBranch)
      ? [git.defaultBaseBranch, ...COMMON_BASE_BRANCHES]
      : COMMON_BASE_BRANCHES;

  const browseWorktreesDir = async () => {
    const picked = await open({ directory: true, multiple: false });
    if (typeof picked !== 'string') return;
    setWorktreesDirDraft(picked);
    onChange({ ...git, worktreesDir: picked });
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3 py-1.5">
        <div className="min-w-0">
          <span className={rowLabelClass}>{t('settings.git.defaultBaseBranch.label')}</span>
          <span className={rowHintClass}>{t('settings.git.defaultBaseBranch.hint')}</span>
        </div>
        <Select
          value={git.defaultBaseBranch ?? CURRENT_BRANCH_VALUE}
          onValueChange={(v) =>
            onChange({ ...git, defaultBaseBranch: v === CURRENT_BRANCH_VALUE ? null : v })
          }
        >
          <SelectTrigger
            size="sm"
            className="w-40 flex-none text-[12px]"
            aria-label={t('settings.git.defaultBaseBranch.label')}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={CURRENT_BRANCH_VALUE}>
              {t('settings.git.defaultBaseBranch.current')}
            </SelectItem>
            {baseBranchOptions.map((item) => (
              <SelectItem key={item} value={item}>
                {item}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="flex items-center justify-between gap-3 py-1.5">
        <div className="min-w-0">
          <span className={rowLabelClass}>{t('settings.git.defaultRemote.label')}</span>
          <span className={rowHintClass}>{t('settings.git.defaultRemote.hint')}</span>
        </div>
        <Input
          type="text"
          className="h-7 w-32 flex-none text-[12px]"
          value={defaultRemoteDraft}
          onChange={(e) => setDefaultRemoteDraft(e.target.value)}
          onBlur={commitDefaultRemote}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            commitDefaultRemote();
            e.currentTarget.blur();
          }}
          placeholder={t('settings.git.defaultRemote.placeholder')}
        />
      </div>

      <div className="flex items-center justify-between gap-3 py-1.5">
        <div className="min-w-0">
          <span className={rowLabelClass}>{t('settings.git.worktreesDir.label')}</span>
          <span className={rowHintClass}>{t('settings.git.worktreesDir.hint')}</span>
        </div>
        <div className="flex flex-none items-center gap-1">
          <Input
            type="text"
            className="h-7 w-40 text-[12px]"
            value={worktreesDirDraft}
            onChange={(e) => setWorktreesDirDraft(e.target.value)}
            onBlur={commitWorktreesDir}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              commitWorktreesDir();
              e.currentTarget.blur();
            }}
            placeholder={t('settings.git.worktreesDir.placeholder')}
          />
          {isTauri ? (
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              title={t('workspace.form.browse')}
              onClick={browseWorktreesDir}
            >
              <FolderOpen size={14} />
            </Button>
          ) : null}
        </div>
      </div>

      <div className="flex items-center justify-between gap-3 py-1.5">
        <div className="min-w-0">
          <span className={rowLabelClass}>{t('settings.git.deleteBranchOnRemove.label')}</span>
          <span className={rowHintClass}>{t('settings.git.deleteBranchOnRemove.hint')}</span>
        </div>
        <Checkbox
          checked={git.deleteBranchOnRemove}
          onCheckedChange={(checked) => onChange({ ...git, deleteBranchOnRemove: checked === true })}
        />
      </div>

      <div className="flex items-center justify-between gap-3 py-1.5">
        <div className="min-w-0">
          <span className={rowLabelClass}>{t('settings.git.autoSync.label')}</span>
          <span className={rowHintClass}>{t('settings.git.autoSync.hint')}</span>
        </div>
        <div className={segmentedGroupClass}>
          {AUTO_SYNC_OPTIONS.map(({ value, key }) => (
            <button
              key={key}
              type="button"
              aria-pressed={value === git.autoSyncIntervalMinutes}
              className={cn(
                segmentedButtonClass,
                value === git.autoSyncIntervalMinutes && 'bg-card text-foreground shadow-sm',
              )}
              onClick={() => onChange({ ...git, autoSyncIntervalMinutes: value })}
            >
              {t(`settings.git.autoSync.option.${key}`)}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * "Ajuda" section: lists every guided tour and lets the user replay it. The
 * replay handler closes the Settings panel first, then starts the tour, so
 * tours whose targets live outside Settings (onboarding, panes) are visible;
 * the Settings tour reopens the panel itself via each step's `before`.
 */
function HelpSection() {
  const { t } = useI18n();
  const { start, actions } = useTour();

  return (
    <div className="flex flex-col gap-4">
      {tours.map((tour) => (
        <div key={tour.id} className="flex items-center justify-between gap-3 py-1.5">
          <div className="min-w-0">
            <span className={rowLabelClass}>{t(tour.nameKey)}</span>
            <span className={rowHintClass}>{t(tour.descriptionKey)}</span>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="flex-none"
            onClick={() => {
              actions.closeSettings();
              start(tour.id);
            }}
          >
            {t('settings.help.replay')}
          </Button>
        </div>
      ))}
    </div>
  );
}

interface AdapterSettingsSectionProps {
  adapter: AdapterInfo;
  launchOptions: AdapterLaunchOptions;
  onChange(next: AdapterLaunchOptions): void;
}

/**
 * Renders one adapter's Settings section purely from its declared
 * `settingsFields` — no adapter-specific code here. A `select` field is a
 * vertical radio-list (a `dangerous` option routes through a confirm dialog
 * before applying); a `text` field is a plain input. Every section also gets
 * the universal "extra arguments" passthrough regardless of what the
 * adapter declares. All display text is derived from an i18n key
 * convention (`settings.adapter.<adapterId>.<fieldKey>[.option.<value>]`)
 * rather than sent over the wire — see `SettingsField`'s doc comment in
 * `@moide/adapters`.
 */
function AdapterSettingsSection({ adapter, launchOptions, onChange }: AdapterSettingsSectionProps) {
  const { t } = useI18n();
  const [pendingDangerous, setPendingDangerous] = useState<{
    field: SettingsField;
    option: SettingsFieldOption;
  } | null>(null);

  const extraArgsValue = launchOptions.extraArgs.join(' ');
  const [extraArgsDraft, setExtraArgsDraft] = useState(extraArgsValue);
  useEffect(() => {
    setExtraArgsDraft(extraArgsValue);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [extraArgsValue]);

  const setFieldValue = (fieldKey: string, value: string) => {
    onChange({ ...launchOptions, options: { ...launchOptions.options, [fieldKey]: value } });
  };

  const commitExtraArgs = () => {
    // Naive whitespace split — a quoted value with embedded spaces (e.g.
    // `--allowedTools "Bash(git log *)"`) isn't supported, see the field's
    // hint copy and `AdapterLaunchOptionsSchema` in `@moide/protocol`.
    const extraArgs = extraArgsDraft.trim().split(/\s+/).filter(Boolean);
    onChange({ ...launchOptions, extraArgs });
  };

  // Same as the git section: flush the extra-args draft on unmount so it
  // isn't lost when the dialog is closed while the input still has focus
  // (React skips onBlur during unmount). Only fires when it actually changed.
  const flushRef = useRef(() => {});
  flushRef.current = () => {
    const extraArgs = extraArgsDraft.trim().split(/\s+/).filter(Boolean);
    if (extraArgs.join(' ') !== launchOptions.extraArgs.join(' ')) {
      onChange({ ...launchOptions, extraArgs });
    }
  };
  useEffect(() => () => flushRef.current(), []);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between border-b border-border pb-2">
        <span className="text-[12.5px] font-semibold text-foreground">{adapter.label}</span>
        {adapter.docsUrl ? (
          <a
            href={adapter.docsUrl}
            target="_blank"
            rel="noreferrer"
            className="text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
          >
            {t('settings.adapter.docsLink')} ↗
          </a>
        ) : null}
      </div>

      {adapter.settingsFields.map((field) => {
        const currentValue = launchOptions.options[field.key] ?? field.default;
        const fieldKeyPrefix = `settings.adapter.${adapter.id}.${field.key}`;
        return (
          <div key={field.key}>
            <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-dim">
              {t(`${fieldKeyPrefix}.label`)}
            </h3>
            {field.type === 'select' ? (
              <div className="flex flex-col gap-1">
                {(field.options ?? []).map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={option.value === currentValue}
                    className={cn(
                      'flex flex-col items-start gap-0.5 rounded-sm border border-transparent px-2 py-[7px] text-left transition-colors duration-[120ms] ease hover:bg-sidebar-accent',
                      option.value === currentValue && 'border-dim bg-sidebar-accent',
                    )}
                    onClick={() => {
                      if (option.value === currentValue) return;
                      if (option.dangerous) {
                        setPendingDangerous({ field, option });
                        return;
                      }
                      setFieldValue(field.key, option.value);
                    }}
                  >
                    <span className={cn(rowLabelClass, option.dangerous && 'text-destructive')}>
                      {t(`${fieldKeyPrefix}.option.${option.value}.label`)}
                    </span>
                    <span className={rowHintClass}>{t(`${fieldKeyPrefix}.option.${option.value}.hint`)}</span>
                  </button>
                ))}
              </div>
            ) : (
              <Input
                type="text"
                className="text-[12px]"
                value={currentValue}
                onChange={(e) => setFieldValue(field.key, e.target.value)}
                placeholder={t(`${fieldKeyPrefix}.placeholder`)}
              />
            )}
          </div>
        );
      })}

      <div>
        <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-dim">
          {t('settings.session.extraArgs.label')}
        </h3>
        <Input
          type="text"
          className="font-mono text-[12px]"
          value={extraArgsDraft}
          onChange={(e) => setExtraArgsDraft(e.target.value)}
          onBlur={commitExtraArgs}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            commitExtraArgs();
            e.currentTarget.blur();
          }}
          placeholder={t('settings.session.extraArgs.placeholder')}
        />
        <p className={cn(rowHintClass, 'mt-1')}>{t('settings.session.extraArgs.hint')}</p>
      </div>

      <AlertDialog
        open={pendingDangerous !== null}
        onOpenChange={(o) => {
          if (!o) setPendingDangerous(null);
        }}
      >
        <AlertDialogContent className="sm:max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingDangerous
                ? t('settings.dangerousConfirm.title', {
                    option: t(
                      `settings.adapter.${adapter.id}.${pendingDangerous.field.key}.option.${pendingDangerous.option.value}.label`,
                    ),
                  })
                : ''}
            </AlertDialogTitle>
            <AlertDialogDescription className="text-pretty">
              {pendingDangerous
                ? t(
                    `settings.adapter.${adapter.id}.${pendingDangerous.field.key}.option.${pendingDangerous.option.value}.hint`,
                  )
                : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setPendingDangerous(null)}>
              {t('settings.dangerousConfirm.cancel')}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (pendingDangerous) setFieldValue(pendingDangerous.field.key, pendingDangerous.option.value);
                setPendingDangerous(null);
              }}
            >
              {t('settings.dangerousConfirm.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
