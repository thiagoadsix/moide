import { useEffect, useRef, useState } from 'react';
import type {
  AdapterInfo,
  AdapterLaunchOptions,
  SettingsField,
  SettingsFieldOption,
} from '@moide/protocol';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../ui/alert-dialog';
import { Input } from '../ui/input';
import { useI18n } from '../../i18n/I18nProvider';
import { cn } from '../../lib/utils';
import { rowHintClass, rowLabelClass } from './styles';

interface AdapterSettingsSectionProps {
  adapter: AdapterInfo;
  launchOptions: AdapterLaunchOptions;
  onChange(next: AdapterLaunchOptions): void;
}

export function AdapterSettingsSection({ adapter, launchOptions, onChange }: AdapterSettingsSectionProps) {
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
    const extraArgs = extraArgsDraft.trim().split(/\s+/).filter(Boolean);
    onChange({ ...launchOptions, extraArgs });
  };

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
