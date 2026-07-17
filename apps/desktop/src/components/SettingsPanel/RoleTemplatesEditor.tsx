import type { RoleInstructionTemplates, TeamRole } from '@moide/protocol';
import { Button } from '../ui/button';
import { Textarea } from '../ui/textarea';
import { useI18n } from '../../i18n/I18nProvider';
import { rowHintClass, rowLabelClass } from './styles';

const ROLES: TeamRole[] = ['lead', 'worker', 'reviewer'];

const ROLE_TEMPLATE_VARS = '{{team}} {{workspace}} {{branch}} {{name}} {{nameSlug}} {{front}} {{ownedPaths}}';

interface RoleTemplatesEditorProps {
  value: RoleInstructionTemplates;
  onChange(next: RoleInstructionTemplates): void;
  baseTemplates: Record<TeamRole, string>;
}

export function RoleTemplatesEditor({ value, onChange, baseTemplates }: RoleTemplatesEditorProps) {
  const { t } = useI18n();

  return (
    <div className="flex flex-col gap-4">
      {ROLES.map((role) => (
        <div key={role} className="flex flex-col gap-1.5">
          <div className="flex items-center gap-1.5">
            <span className={rowLabelClass}>{t(`settings.roleTemplates.role.${role}`)}</span>
            {value[role] !== undefined ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="ml-auto h-5 px-1.5 text-[10px] text-muted-foreground"
                onClick={() => onChange({ ...value, [role]: undefined })}
              >
                {t('settings.roleTemplates.reset')}
              </Button>
            ) : null}
          </div>
          <Textarea
            className="min-h-40 font-mono text-[12px] leading-[1.7]"
            value={value[role] ?? ''}
            placeholder={baseTemplates[role]}
            aria-label={t(`settings.roleTemplates.role.${role}`)}
            spellCheck={false}
            onChange={(e) => {
              const text = e.target.value;
              onChange({ ...value, [role]: text.trim() ? text : undefined });
            }}
          />
        </div>
      ))}
      <p className={rowHintClass}>
        {t('settings.roleTemplates.vars.label')}{' '}
        <span className="font-mono">{ROLE_TEMPLATE_VARS}</span>
      </p>
    </div>
  );
}
