import { useEffect, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { useI18n } from '../../i18n/I18nProvider';
import { rowHintClass, rowLabelClass } from './styles';

interface WorktreeSetupSectionProps {
  worktreeSetup: string[];
  onChange(next: string[]): void;
}

export function WorktreeSetupSection({ worktreeSetup, onChange }: WorktreeSetupSectionProps) {
  const { t } = useI18n();

  const [draft, setDraft] = useState<string[]>(worktreeSetup);
  useEffect(() => setDraft(worktreeSetup), [worktreeSetup]);

  const commit = (next: string[]) => {
    const cleaned = next.map((entry) => entry.trim()).filter(Boolean);
    if (cleaned.join('\n') !== worktreeSetup.join('\n')) onChange(cleaned);
  };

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
