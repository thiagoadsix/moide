import { useEffect, useRef, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { FolderOpen } from 'lucide-react';
import type { GitSettings } from '@moide/protocol';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../ui/select';
import { useI18n } from '../../i18n/I18nProvider';
import { cn } from '../../lib/utils';
import { rowHintClass, rowLabelClass, segmentedButtonClass, segmentedGroupClass } from './styles';

const COMMON_BASE_BRANCHES = ['main', 'master', 'develop', 'trunk'];
const CURRENT_BRANCH_VALUE = '__current__';

const AUTO_SYNC_OPTIONS: { value: number | null; key: string }[] = [
  { value: null, key: 'off' },
  { value: 5, key: '5m' },
  { value: 15, key: '15m' },
  { value: 30, key: '30m' },
  { value: 60, key: '1h' },
];

interface GitSettingsSectionProps {
  git: GitSettings;
  isTauri: boolean;
  onChange(next: GitSettings): void;
}

export function GitSettingsSection({ git, isTauri, onChange }: GitSettingsSectionProps) {
  const { t } = useI18n();

  const [defaultRemoteDraft, setDefaultRemoteDraft] = useState(git.defaultRemote ?? '');
  useEffect(() => setDefaultRemoteDraft(git.defaultRemote ?? ''), [git.defaultRemote]);

  const [worktreesDirDraft, setWorktreesDirDraft] = useState(git.worktreesDir ?? '');
  useEffect(() => setWorktreesDirDraft(git.worktreesDir ?? ''), [git.worktreesDir]);

  const commitDefaultRemote = () => onChange({ ...git, defaultRemote: defaultRemoteDraft.trim() || null });
  const commitWorktreesDir = () => onChange({ ...git, worktreesDir: worktreesDirDraft.trim() || null });

  const flushRef = useRef(() => {});
  flushRef.current = () => {
    const nextRemote = defaultRemoteDraft.trim() || null;
    const nextWorktrees = worktreesDirDraft.trim() || null;
    if (nextRemote !== git.defaultRemote || nextWorktrees !== git.worktreesDir) {
      onChange({ ...git, defaultRemote: nextRemote, worktreesDir: nextWorktrees });
    }
  };
  useEffect(() => () => flushRef.current(), []);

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
