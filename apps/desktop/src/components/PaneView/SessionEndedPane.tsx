import { Plus, RotateCcw, SquareTerminal } from 'lucide-react';
import { Button } from '../ui/button';
import { useI18n } from '../../i18n/I18nProvider';

export function SessionEndedPane({
  onNewSession,
  onRemove,
}: {
  onNewSession: () => void;
  onRemove: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 bg-muted p-6 text-center [animation:banner-in_200ms_ease] motion-reduce:[animation:none]">
      <span className="flex size-14 flex-none items-center justify-center rounded-full border border-border bg-card text-muted-foreground">
        <SquareTerminal size={22} strokeWidth={1.5} />
      </span>
      <div className="flex max-w-[300px] flex-col gap-1.5">
        <p className="m-0 text-[13px] font-semibold text-foreground">{t('pane.ended.title')}</p>
        <p className="m-0 text-[12px] leading-normal text-muted-foreground">{t('pane.ended.hint')}</p>
      </div>
      <div className="flex items-center gap-2">
        <Button type="button" size="sm" onClick={onNewSession}>
          <RotateCcw size={14} />
          {t('pane.ended.newSession')}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onRemove}>
          <Plus size={14} className="rotate-45" />
          {t('session.action.remove')}
        </Button>
      </div>
    </div>
  );
}
