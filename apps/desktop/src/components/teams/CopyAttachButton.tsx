import { useRef } from 'react';
import { useI18n } from '../../i18n/I18nProvider';
import { Button } from '../ui/button';
import { CopyIcon, type CopyIconHandle } from '../ui/icons/copy';

export function CopyAttachButton({
  copied,
  command,
  onCopy,
}: {
  copied: boolean;
  command: string;
  onCopy: () => void;
}) {
  const { t } = useI18n();
  const iconRef = useRef<CopyIconHandle>(null);
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      className="relative flex-none cursor-pointer text-muted-foreground opacity-0 transition-opacity duration-150 group-hover/row:opacity-100 focus-visible:opacity-100 hover:text-foreground"
      title={command}
      aria-label={copied ? t('session.action.copyAttach.copied') : t('session.action.copyAttach')}
      onClick={onCopy}
      onMouseEnter={() => iconRef.current?.startAnimation()}
      onMouseLeave={() => iconRef.current?.stopAnimation()}
    >
      <CopyIcon ref={iconRef} size={12} />
      <span aria-live="polite" className="sr-only">
        {copied ? t('session.action.copyAttach.copied') : ''}
      </span>
    </Button>
  );
}
