import { useRef } from 'react';
import { useI18n } from '../../../i18n/I18nProvider';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '../../ui/sidebar';
import { PlusIcon, type PlusIconHandle } from '../../ui/icons/plus';
import { FolderPlusIcon, type FolderPlusIconHandle } from '../../ui/icons/folder-plus';
import { navItemBase, navItemLabelClass } from '../styles';

interface SessionsNavProps {
  openNewWorkspaceDialog: () => void;
  setAddProjectDialogOpen: (open: boolean) => void;
}

/** The two top-level nav actions of the Sessões tab — "New workspace" and
 * "Add project". */
export function SessionsNav(props: SessionsNavProps) {
  const { openNewWorkspaceDialog, setAddProjectDialogOpen } = props;
  const { t } = useI18n();
  const newWorkspacePlusRef = useRef<PlusIconHandle>(null);
  const addProjectFolderRef = useRef<FolderPlusIconHandle>(null);
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton
          data-tour="sidebar.new-workspace"
          className={navItemBase}
          onClick={openNewWorkspaceDialog}
          onMouseEnter={() => newWorkspacePlusRef.current?.startAnimation()}
          onMouseLeave={() => newWorkspacePlusRef.current?.stopAnimation()}
        >
          <PlusIcon ref={newWorkspacePlusRef} size={14} className="flex-none" />
          <span className={navItemLabelClass}>{t('workspace.new.action')}</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
      <SidebarMenuItem>
        <SidebarMenuButton
          className={navItemBase}
          onClick={() => setAddProjectDialogOpen(true)}
          onMouseEnter={() => addProjectFolderRef.current?.startAnimation()}
          onMouseLeave={() => addProjectFolderRef.current?.stopAnimation()}
        >
          <FolderPlusIcon ref={addProjectFolderRef} size={14} className="flex-none" />
          <span className={navItemLabelClass}>{t('workspace.project.add')}</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
