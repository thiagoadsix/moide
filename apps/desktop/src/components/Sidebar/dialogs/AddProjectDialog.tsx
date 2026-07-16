import { useRef, type FormEvent, type ReactNode } from 'react';
import { useI18n } from '../../../i18n/I18nProvider';
import { cn } from '../../../lib/utils';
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
import { FolderPlusIcon } from '../../ui/icons/folder-plus';
import { FolderOpenIcon, type FolderOpenIconHandle } from '../../ui/icons/folder-open';
import {
  dialogErrorBannerClass,
  fieldBrowseBtnClass,
  fieldClass,
  fieldInputClass,
} from '../styles';

/** "Add project" reads as the plain/secondary, setup-y action; "New
 * workspace" reads as the primary, everyday one — same distinction as the
 * two nav buttons that open them, just carried into the dialog header. */
const dialogIconBadgeSecondaryClass =
  'flex size-8 flex-none items-center justify-center rounded-md border border-border bg-muted text-muted-foreground';

interface AddProjectDialogProps {
  addProjectDialogOpen: boolean;
  setAddProjectDialogOpen: (open: boolean) => void;
  newProjectPath: string;
  setNewProjectPath: (path: string) => void;
  submitAddProject: (e: FormEvent) => void;
  browseNewProjectPath: () => void;
  errorContent: ReactNode;
  lastError: string | null;
  lastErrorCode: string | null;
  isTauri: boolean;
}

/** The standalone "Add project" dialog — pins a repo path as a project. */
export function AddProjectDialog(props: AddProjectDialogProps) {
  const {
    addProjectDialogOpen,
    setAddProjectDialogOpen,
    newProjectPath,
    setNewProjectPath,
    submitAddProject,
    browseNewProjectPath,
    errorContent,
    lastError,
    lastErrorCode,
    isTauri,
  } = props;
  const { t } = useI18n();
  const browseProjectFolderRef = useRef<FolderOpenIconHandle>(null);
  return (
    <Dialog open={addProjectDialogOpen} onOpenChange={setAddProjectDialogOpen}>
      <DialogContent className="sm:max-w-md" onOpenAutoFocus={(e) => e.preventDefault()}>
        <DialogHeader>
          <div className="flex items-start gap-3">
            <span className={dialogIconBadgeSecondaryClass}>
              <FolderPlusIcon size={15} />
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-1 pt-0.5">
              <DialogTitle>{t('workspace.project.add')}</DialogTitle>
              <DialogDescription>{t('workspace.project.dialog.subtitle')}</DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {lastError && lastErrorCode !== 'not_a_repo' ? (
          <p className={dialogErrorBannerClass}>{errorContent}</p>
        ) : null}

        <form className="flex flex-col gap-3" onSubmit={submitAddProject}>
          <div className={fieldClass}>
            <Input
              className={cn(fieldInputClass, 'font-mono')}
              value={newProjectPath}
              onChange={(e) => setNewProjectPath(e.target.value)}
              placeholder={t('workspace.form.repoPath.placeholder')}
              aria-label={t('workspace.form.repoPath.label')}
              spellCheck={false}
            />
            {isTauri ? (
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                className={fieldBrowseBtnClass}
                title={t('workspace.form.browse')}
                onClick={browseNewProjectPath}
                onMouseEnter={() => browseProjectFolderRef.current?.startAnimation()}
                onMouseLeave={() => browseProjectFolderRef.current?.stopAnimation()}
              >
                <FolderOpenIcon ref={browseProjectFolderRef} size={14} />
              </Button>
            ) : null}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              className="flex-1 sm:flex-none"
              onClick={() => setAddProjectDialogOpen(false)}
            >
              {t('workspace.form.cancel')}
            </Button>
            <Button type="submit" className="flex-1 sm:flex-none" disabled={!newProjectPath.trim()}>
              {t('workspace.project.submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
