import { useEffect, useRef } from 'react';
import { useI18n } from '../../../i18n/I18nProvider';
import { generateRandomName } from '../../../lib/random-name';
import { cn } from '../../../lib/utils';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../ui/dialog';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { Checkbox } from '../../ui/checkbox';
import { RefreshCwIcon, type RefreshCwIconHandle } from '../../ui/icons/refresh-cw';
import { fieldBrowseBtnClass, fieldClass, fieldInputClass } from '../styles';
import type { PendingCreate } from '../types';

interface NamingDialogProps {
  pendingCreate: PendingCreate | null;
  setPendingCreate: (p: PendingCreate | null) => void;
  namingValue: string;
  setNamingValue: (v: string) => void;
  autoNameChecked: boolean;
  setAutoNameChecked: (c: boolean) => void;
  confirmNaming: () => void;
}

/** The session/workspace naming dialog — open while `pendingCreate` is
 * non-null; nothing is actually created until it's confirmed. */
export function NamingDialog(props: NamingDialogProps) {
  const {
    pendingCreate,
    setPendingCreate,
    namingValue,
    setNamingValue,
    autoNameChecked,
    setAutoNameChecked,
    confirmNaming,
  } = props;
  const { t } = useI18n();
  const namingInputRef = useRef<HTMLInputElement>(null);
  const namingShuffleRef = useRef<RefreshCwIconHandle>(null);

  useEffect(() => {
    if (pendingCreate) namingInputRef.current?.select();
  }, [pendingCreate]);

  return (
    <Dialog
      open={pendingCreate !== null}
      onOpenChange={(open) => {
        if (!open) setPendingCreate(null);
      }}
    >
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{t('session.naming.title')}</DialogTitle>
        </DialogHeader>
        <div className={fieldClass}>
          <Input
            ref={namingInputRef}
            className={cn(fieldInputClass, 'font-mono')}
            value={namingValue}
            onChange={(e) => setNamingValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                confirmNaming();
              }
            }}
            aria-label={t('session.naming.inputLabel')}
            spellCheck={false}
          />
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            className={fieldBrowseBtnClass}
            title={t('session.naming.shuffle')}
            onClick={() => setNamingValue(generateRandomName())}
            onMouseEnter={() => namingShuffleRef.current?.startAnimation()}
            onMouseLeave={() => namingShuffleRef.current?.stopAnimation()}
          >
            <RefreshCwIcon ref={namingShuffleRef} size={13} />
          </Button>
        </div>
        <Label className="flex cursor-pointer items-center gap-2 text-[12px] font-normal text-muted-foreground">
          <Checkbox
            checked={autoNameChecked}
            onCheckedChange={(checked) => setAutoNameChecked(checked === true)}
          />
          {t('session.naming.autoAlways')}
        </Label>
        <DialogFooter>
          <Button type="button" variant="ghost" className="flex-1" onClick={() => setPendingCreate(null)}>
            {t('workspace.form.cancel')}
          </Button>
          <Button type="button" className="flex-1" onClick={confirmNaming}>
            {t('session.naming.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
