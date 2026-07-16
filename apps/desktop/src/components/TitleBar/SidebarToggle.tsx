import { useRef } from 'react';
import { useI18n } from '../../i18n/I18nProvider';
import { useSidebar } from '../ui/sidebar';
import { Button } from '../ui/button';
import { PanelLeftCloseIcon, type PanelLeftCloseIconHandle } from '../ui/icons/panel-left-close';
import { PanelLeftOpenIcon, type PanelLeftOpenIconHandle } from '../ui/icons/panel-left-open';
import { titlebarBtn } from './styles';

/** The sidebar fully retracts when collapsed, so its own toggle can't live
 * inside it — the title bar is the one place always on screen. Uses the ghost
 * `Button` (not shadcn's `SidebarTrigger`) so it visually matches the OS
 * window-chrome buttons next to it; only the collapse state/toggle itself
 * comes from `useSidebar()`. */
export function SidebarToggle() {
  const { t } = useI18n();
  const { state, toggleSidebar } = useSidebar();
  const sidebarCollapsed = state === 'collapsed';
  const panelCloseIconRef = useRef<PanelLeftCloseIconHandle>(null);
  const panelOpenIconRef = useRef<PanelLeftOpenIconHandle>(null);

  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className={titlebarBtn}
      title={t('sidebar.toggle')}
      aria-label={t('sidebar.toggle')}
      aria-pressed={sidebarCollapsed}
      onClick={toggleSidebar}
      onMouseEnter={() => {
        panelCloseIconRef.current?.startAnimation();
        panelOpenIconRef.current?.startAnimation();
      }}
      onMouseLeave={() => {
        panelCloseIconRef.current?.stopAnimation();
        panelOpenIconRef.current?.stopAnimation();
      }}
    >
      {sidebarCollapsed ? (
        <PanelLeftOpenIcon ref={panelOpenIconRef} size={13} />
      ) : (
        <PanelLeftCloseIcon ref={panelCloseIconRef} size={13} />
      )}
    </Button>
  );
}
