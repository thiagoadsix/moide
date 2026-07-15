import { useEffect, useRef, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { APP_DISPLAY_NAME } from '@moide/protocol';
import { Logo } from './Logo';
import { INSTANCE_TAG, INSTANCE_COLOR } from '../lib/instance';
import { isTauriEnv } from '../lib/daemon';
import { useI18n } from '../i18n/I18nProvider';
import { useSidebar } from './ui/sidebar';
import { Button } from './ui/button';
import { RestoreIcon } from './ui/icons/restore';
import { XIcon, type XIconHandle } from './ui/icons/x';
import { MaximizeIcon, type MaximizeIconHandle } from './ui/icons/maximize';
import { MinimizeIcon, type MinimizeIconHandle } from './ui/icons/minimize';
import { PanelLeftCloseIcon, type PanelLeftCloseIconHandle } from './ui/icons/panel-left-close';
import { PanelLeftOpenIcon, type PanelLeftOpenIconHandle } from './ui/icons/panel-left-open';

/** No official low-effort Tauri API for this without pulling in the OS
 * plugin — UA/platform sniffing is the standard lightweight workaround for
 * a single "is this macOS" check in a custom title bar. */
function isMacOS(): boolean {
  const platform = navigator.platform || navigator.userAgent;
  return /mac/i.test(platform);
}

/**
 * Fully custom title bar (native decorations disabled in tauri.conf.json)
 * so window chrome looks the same on macOS/Windows/Linux. The drag region
 * is opt-in per element via `data-tauri-drag-region` — buttons inside it
 * are excluded automatically since they don't carry that attribute.
 *
 * Button side/order follows OS convention: macOS puts close/minimize/zoom
 * on the left; Windows and Linux put minimize/maximize/close on the right.
 * The sidebar toggle sits next to whichever side the window controls are
 * on — the sidebar fully retracts when collapsed, so its own toggle can't
 * live inside it; this is the one place that's always on screen. Uses the
 * ghost `Button` (not shadcn's `SidebarTrigger`) so it visually matches the
 * OS window-chrome buttons right next to it — only the collapse
 * state/toggle itself comes from `useSidebar()`.
 */
export function TitleBar() {
  const [maximized, setMaximized] = useState(false);
  const { t } = useI18n();
  const { state, toggleSidebar } = useSidebar();
  const sidebarCollapsed = state === 'collapsed';
  const minimizeIconRef = useRef<MinimizeIconHandle>(null);
  const maximizeIconRef = useRef<MaximizeIconHandle>(null);
  const closeIconRef = useRef<XIconHandle>(null);
  const panelCloseIconRef = useRef<PanelLeftCloseIconHandle>(null);
  const panelOpenIconRef = useRef<PanelLeftOpenIconHandle>(null);

  useEffect(() => {
    if (!isTauriEnv()) return;
    const win = getCurrentWindow();
    let disposed = false;

    win.isMaximized().then((m) => {
      if (!disposed) setMaximized(m);
    });
    const unlistenPromise = win.onResized(() => {
      win.isMaximized().then((m) => {
        if (!disposed) setMaximized(m);
      });
    });

    return () => {
      disposed = true;
      unlistenPromise.then((unlisten) => unlisten());
    };
  }, []);

  if (!isTauriEnv()) return null;
  const win = getCurrentWindow();
  const mac = isMacOS();

  const titlebarBtn =
    'cursor-pointer rounded-sm text-muted-foreground duration-[120ms] hover:bg-card hover:text-foreground';

  const minimizeBtn = (
    <Button
      key="minimize"
      variant="ghost"
      size="icon-sm"
      className={titlebarBtn}
      aria-label="Minimize"
      onClick={() => win.minimize()}
      onMouseEnter={() => minimizeIconRef.current?.startAnimation()}
      onMouseLeave={() => minimizeIconRef.current?.stopAnimation()}
    >
      <MinimizeIcon ref={minimizeIconRef} size={13} />
    </Button>
  );
  const maximizeBtn = (
    <Button
      key="maximize"
      variant="ghost"
      size="icon-sm"
      className={titlebarBtn}
      aria-label={maximized ? 'Restore' : 'Maximize'}
      onClick={() => win.toggleMaximize()}
      onMouseEnter={() => maximizeIconRef.current?.startAnimation()}
      onMouseLeave={() => maximizeIconRef.current?.stopAnimation()}
    >
      {maximized ? (
        <RestoreIcon size={13} />
      ) : (
        <MaximizeIcon ref={maximizeIconRef} size={13} />
      )}
    </Button>
  );
  const closeBtn = (
    <Button
      key="close"
      variant="ghost"
      size="icon-sm"
      className={`${titlebarBtn} hover:bg-muted`}
      aria-label="Close"
      onClick={() => win.close()}
      onMouseEnter={() => closeIconRef.current?.startAnimation()}
      onMouseLeave={() => closeIconRef.current?.stopAnimation()}
    >
      <XIcon ref={closeIconRef} size={13} />
    </Button>
  );

  const controls = mac ? [closeBtn, minimizeBtn, maximizeBtn] : [minimizeBtn, maximizeBtn, closeBtn];

  const sidebarToggle = (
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

  return (
    <div
      className="relative flex h-9 flex-none select-none items-center bg-background px-2"
      data-tauri-drag-region
      onDoubleClick={() => win.toggleMaximize()}
    >
      {mac ? (
        <>
          <div className="flex flex-none items-center gap-0.5">{controls}</div>
          {sidebarToggle}
        </>
      ) : (
        <>
          {sidebarToggle}
          <div className="ml-auto flex flex-none items-center gap-0.5">{controls}</div>
        </>
      )}
      <span
        className="absolute left-1/2 top-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center"
        data-tauri-drag-region
        role="img"
        aria-label={INSTANCE_TAG ? `${APP_DISPLAY_NAME} · ${INSTANCE_TAG}` : APP_DISPLAY_NAME}
        title={INSTANCE_TAG ? `${APP_DISPLAY_NAME} · ${INSTANCE_TAG}` : APP_DISPLAY_NAME}
      >
        <Logo className="size-[18px]" color={INSTANCE_COLOR || undefined} />
        {INSTANCE_TAG ? (
          <span
            className="ml-1.5 rounded-full px-1.5 py-px text-[10px] font-semibold uppercase leading-none tracking-wide text-white"
            style={INSTANCE_COLOR ? { backgroundColor: INSTANCE_COLOR } : undefined}
          >
            {INSTANCE_TAG}
          </span>
        ) : null}
      </span>
    </div>
  );
}
