import type { RoleInstructionTemplates } from '@moide/protocol';
import { builtinRoleTemplates } from '@moide/protocol';
import { useI18n } from '../../i18n/I18nProvider';
import { RoleTemplatesEditor } from './RoleTemplatesEditor';
import { rowHintClass } from './styles';

interface RoleTemplatesSectionProps {
  value: RoleInstructionTemplates;
  onChange(next: RoleInstructionTemplates): void;
}

export function RoleTemplatesSection({ value, onChange }: RoleTemplatesSectionProps) {
  const { t } = useI18n();

  return (
    <div className="flex flex-col gap-4">
      <span className={rowHintClass}>{t('settings.roleTemplates.hint')}</span>
      <RoleTemplatesEditor value={value} onChange={onChange} baseTemplates={builtinRoleTemplates} />
    </div>
  );
}
