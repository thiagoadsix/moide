import type { ContextIndicatorSettings } from '@moide/protocol';
import { CONTEXT_INDICATOR_FIELD_KEYS } from '@moide/protocol';
import { Checkbox } from '../ui/checkbox';
import { useI18n } from '../../i18n/I18nProvider';
import { cn } from '../../lib/utils';
import { rowHintClass, rowLabelClass } from './styles';

interface ContextIndicatorSectionProps {
  value: ContextIndicatorSettings;
  onChange(next: ContextIndicatorSettings): void;
}

export function ContextIndicatorSection({ value, onChange }: ContextIndicatorSectionProps) {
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
