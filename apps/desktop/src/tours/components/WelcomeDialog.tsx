import { useRef } from 'react';
import { useI18n } from '@/i18n/I18nProvider';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useTour } from '../context/TourProvider';

// First-run offer to take the onboarding tour. `ready` is passed by App so the
// dialog never flashes before the real completion state (daemon settings) has
// loaded. The dialog shows at most once per app run and never re-offers after
// the user acts — start, skip, or dismiss all persist as "completed".
export function WelcomeDialog({ ready }: { ready: boolean }) {
  const { t } = useI18n();
  const { activeTour, start, dismiss, isCompleted } = useTour();
  // Ensures the dialog shows once per run and never reopens after the user acts.
  const hasResolvedThisRun = useRef(false);

  const open =
    ready &&
    !isCompleted('onboarding') &&
    activeTour == null &&
    !hasResolvedThisRun.current;

  const handleStart = () => {
    hasResolvedThisRun.current = true;
    start('onboarding');
  };

  // Skip / Escape / click-outside all mean "don't re-offer": mark completed.
  const handleSkip = () => {
    hasResolvedThisRun.current = true;
    dismiss('onboarding');
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) handleSkip(); }}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{t('tour.welcome.title')}</DialogTitle>
          <DialogDescription>{t('tour.welcome.body')}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={handleSkip}>
            {t('tour.welcome.skip')}
          </Button>
          <Button onClick={handleStart}>{t('tour.welcome.start')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
