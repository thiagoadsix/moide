import { Button } from '../ui/button';
import { useI18n } from '../../i18n/I18nProvider';
import { tours, useTour } from '../../tours';
import { rowHintClass, rowLabelClass } from './styles';

export function HelpSection() {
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
