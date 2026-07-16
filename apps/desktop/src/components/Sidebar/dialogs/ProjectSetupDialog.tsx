import type { Dispatch, SetStateAction } from 'react';
import type { ProjectInfo } from '@moide/protocol';
import { useI18n } from '../../../i18n/I18nProvider';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../ui/dialog';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { PlusIcon } from '../../ui/icons/plus';
import { XIcon } from '../../ui/icons/x';

interface ProjectSetupDialogProps {
  setupProject: ProjectInfo | null;
  setSetupProject: (p: ProjectInfo | null) => void;
  setupDraft: string[];
  setSetupDraft: Dispatch<SetStateAction<string[]>>;
  saveProjectSetup: () => void;
}

/** Per-project setup scripts editor — arbitrary paths (files or dirs) that
 * run for every workspace created under this project, in addition to the
 * global list and any committed `.moide/setup*` scripts. */
export function ProjectSetupDialog(props: ProjectSetupDialogProps) {
  const { setupProject, setSetupProject, setupDraft, setSetupDraft, saveProjectSetup } = props;
  const { t } = useI18n();
  return (
    <Dialog
      open={setupProject !== null}
      onOpenChange={(open) => {
        if (!open) setSetupProject(null);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('workspace.project.setup')}</DialogTitle>
          <DialogDescription>
            {t('workspace.project.setupDescription', { name: setupProject?.name ?? '' })}
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-w-0 flex-col gap-2">
          {setupDraft.map((value, i) => (
            <div key={i} className="flex min-w-0 items-center gap-1.5">
              <Input
                className="font-mono text-[12.5px]"
                value={value}
                placeholder={t('workspace.project.setupPlaceholder')}
                spellCheck={false}
                onChange={(e) =>
                  setSetupDraft((prev) => prev.map((v, j) => (j === i ? e.target.value : v)))
                }
              />
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                title={t('workspace.project.setupRemove')}
                onClick={() =>
                  setSetupDraft((prev) =>
                    prev.length > 1 ? prev.filter((_, j) => j !== i) : [''],
                  )
                }
              >
                <XIcon size={13} />
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="self-start gap-1.5"
            onClick={() => setSetupDraft((prev) => [...prev, ''])}
          >
            <PlusIcon size={13} />
            {t('workspace.project.setupAdd')}
          </Button>
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            className="flex-1 sm:flex-none"
            onClick={() => setSetupProject(null)}
          >
            {t('workspace.form.cancel')}
          </Button>
          <Button type="button" className="flex-1 sm:flex-none" onClick={saveProjectSetup}>
            {t('workspace.project.setupSave')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
