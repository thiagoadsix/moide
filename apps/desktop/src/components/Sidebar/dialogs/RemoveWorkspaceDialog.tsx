import type { WorkspaceInfo } from '@moide/protocol';
import { useI18n } from '../../../i18n/I18nProvider';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../../ui/alert-dialog';

interface RemoveWorkspaceDialogProps {
  confirmRemoveWorkspace: WorkspaceInfo | null;
  setConfirmRemoveWorkspace: (ws: WorkspaceInfo | null) => void;
  onRemoveWorkspace: (workspaceId: string) => void;
}

/** Confirmation before removing a workspace — removing kills every session
 * running in it and deletes the worktree from disk. */
export function RemoveWorkspaceDialog(props: RemoveWorkspaceDialogProps) {
  const { confirmRemoveWorkspace, setConfirmRemoveWorkspace } = props;
  const { t } = useI18n();
  return (
    <AlertDialog
      open={confirmRemoveWorkspace !== null}
      onOpenChange={(open) => {
        if (!open) setConfirmRemoveWorkspace(null);
      }}
    >
      <AlertDialogContent className="sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>{t('workspace.removeDialog.title')}</AlertDialogTitle>
          <AlertDialogDescription className="text-pretty">
            {confirmRemoveWorkspace ? (
              <>
                {t('workspace.removeDialog.description.before')}{' '}
                <strong className="font-medium text-foreground">
                  {confirmRemoveWorkspace.branch}
                </strong>{' '}
                {t('workspace.removeDialog.description.after')}{' '}
                <strong className="font-semibold text-destructive">
                  {t('workspace.removeDialog.description.warning')}
                </strong>
              </>
            ) : null}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => setConfirmRemoveWorkspace(null)}>
            {t('workspace.form.cancel')}
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              if (confirmRemoveWorkspace) props.onRemoveWorkspace(confirmRemoveWorkspace.id);
              setConfirmRemoveWorkspace(null);
            }}
          >
            {t('workspace.removeDialog.confirm')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
