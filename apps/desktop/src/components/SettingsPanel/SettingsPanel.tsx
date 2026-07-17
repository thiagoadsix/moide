import { useState } from 'react';
import { Gauge, GitBranch, HelpCircle, Monitor, Moon, Settings as GeneralIcon, Sun, Terminal, Users } from 'lucide-react';
import type { AdapterInfo, AdapterLaunchOptions, AppSettings } from '@moide/protocol';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../ui/dialog';
import { ScrollArea } from '../ui/scroll-area';
import { useI18n } from '../../i18n/I18nProvider';
import { LOCALES, type Locale } from '../../i18n/translations';
import { useTheme, type ThemePreference } from '../../theme/ThemeProvider';
import { TERMINAL_FONT_SIZES, useTerminalPrefs } from '../../theme/TerminalPrefsProvider';
import { cn, ignoreComboboxOutsideInteraction } from '../../lib/utils';
import { AdapterSettingsSection } from './AdapterSettingsSection';
import { ContextIndicatorSection } from './ContextIndicatorSection';
import { GitSettingsSection } from './GitSettingsSection';
import { HelpSection } from './HelpSection';
import { RoleTemplatesSection } from './RoleTemplatesSection';
import { WorktreeSetupSection } from './WorktreeSetupSection';
import { rowHintClass, rowLabelClass, segmentedButtonClass, segmentedGroupClass } from './styles';

type BuiltinSection = 'general' | 'git' | 'contextIndicator' | 'roleTemplates' | 'help';

const BUILTIN_SECTIONS: { id: BuiltinSection; icon: typeof GeneralIcon }[] = [
  { id: 'general', icon: GeneralIcon },
  { id: 'git', icon: GitBranch },
  { id: 'contextIndicator', icon: Gauge },
  { id: 'roleTemplates', icon: Users },
  { id: 'help', icon: HelpCircle },
];

const THEME_OPTIONS: { value: ThemePreference; icon: typeof Monitor }[] = [
  { value: 'system', icon: Monitor },
  { value: 'light', icon: Sun },
  { value: 'dark', icon: Moon },
];

const LOCALE_LABELS: Record<Locale, string> = { en: 'EN', 'pt-BR': 'PT' };

const BACKEND_PREFERENCE_OPTIONS: AppSettings['backendPreference'][] = ['auto', 'pty'];

const EMPTY_LAUNCH_OPTIONS: AdapterLaunchOptions = { options: {}, extraArgs: [] };

const navItemClass =
  'flex items-center gap-2 rounded-sm px-2 py-[7px] text-left text-[12.5px] font-medium text-muted-foreground enabled:hover:bg-sidebar-accent enabled:hover:text-foreground';

interface SettingsPanelProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  settings: AppSettings;
  adapters: AdapterInfo[];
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

                  <div className="flex items-center justify-between gap-3 py-1.5">
                    <div className="min-w-0">
                      <span className={rowLabelClass}>{t('settings.sessionHistory.label')}</span>
                      <span className={rowHintClass}>{t('settings.sessionHistory.hint')}</span>
                    </div>
                    <Checkbox
                      checked={settings.sessionHistory.enabled}
                      onCheckedChange={(checked) =>
                        onUpdateSettings({ sessionHistory: { enabled: checked === true } })
                      }
                    />
                  </div>

                  <div className="flex items-center justify-between gap-3 py-1.5">
                    <div className="min-w-0">
                      <span className={rowLabelClass}>{t('settings.teamComposition.maxWorkers.label')}</span>
                      <span className={rowHintClass}>{t('settings.teamComposition.maxWorkers.hint')}</span>
                    </div>
                    <Input
                      type="number"
                      min={1}
                      max={8}
                      className="h-7 w-16 flex-none text-[12px]"
                      value={settings.teamComposition.maxWorkers}
                      aria-label={t('settings.teamComposition.maxWorkers.label')}
                      onChange={(e) => {
                        const parsed = Number.parseInt(e.target.value, 10);
                        if (Number.isNaN(parsed)) return;
                        onUpdateSettings({
                          teamComposition: { maxWorkers: Math.min(8, Math.max(1, parsed)) },
                        });
                      }}
                    />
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

              {section === 'roleTemplates' ? (
                <RoleTemplatesSection
                  value={settings.roleInstructions}
                  onChange={(roleInstructions) => onUpdateSettings({ roleInstructions })}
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
