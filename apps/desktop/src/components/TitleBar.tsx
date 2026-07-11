import { useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { APP_DISPLAY_NAME } from '@moide/protocol';
import { isTauriEnv } from '../lib/daemon';
import { useI18n } from '../i18n/I18nProvider';
import { useSidebar } from './ui/sidebar';
import { CloseIcon, MaximizeIcon, MinimizeIcon, PanelLeftIcon, RestoreIcon } from './icons';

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
 * on — collapsed state shrinks the sidebar to an icon rail rather than
 * hiding it outright (see `collapsible="icon"` on `Sidebar.tsx`'s
 * `SidebarRoot`), but the toggle still lives here rather than inside the
 * sidebar itself so it's reachable from the title bar regardless of
 * collapse state. Kept as a plain custom button (not shadcn's
 * `SidebarTrigger`) so it visually matches the OS window-chrome buttons
 * right next to it — only the collapse state/toggle itself comes from
 * `useSidebar()`.
 */
export function TitleBar() {
  const [maximized, setMaximized] = useState(false);
  const { t } = useI18n();
  const { state, toggleSidebar } = useSidebar();
  const sidebarCollapsed = state === 'collapsed';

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
    'flex h-7 w-7 cursor-pointer items-center justify-center rounded-sm bg-transparent text-muted-foreground transition-colors duration-[120ms] ease hover:bg-card hover:text-foreground';

  const minimizeBtn = (
    <button key="minimize" className={titlebarBtn} aria-label="Minimize" onClick={() => win.minimize()}>
      <MinimizeIcon className="size-[13px]" />
    </button>
  );
  const maximizeBtn = (
    <button
      key="maximize"
      className={titlebarBtn}
      aria-label={maximized ? 'Restore' : 'Maximize'}
      onClick={() => win.toggleMaximize()}
    >
      {maximized ? <RestoreIcon className="size-[13px]" /> : <MaximizeIcon className="size-[13px]" />}
    </button>
  );
  const closeBtn = (
    <button
      key="close"
      className={`${titlebarBtn} hover:bg-muted`}
      aria-label="Close"
      onClick={() => win.close()}
    >
      <CloseIcon className="size-[13px]" />
    </button>
  );

  const controls = mac ? [closeBtn, minimizeBtn, maximizeBtn] : [minimizeBtn, maximizeBtn, closeBtn];

  const sidebarToggle = (
    <button
      className={titlebarBtn}
      title={t('sidebar.toggle')}
      aria-label={t('sidebar.toggle')}
      aria-pressed={sidebarCollapsed}
      onClick={toggleSidebar}
    >
      <PanelLeftIcon className="size-[13px]" />
    </button>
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
        className="absolute left-1/2 top-1/2 max-w-[50%] -translate-x-1/2 -translate-y-1/2 overflow-hidden text-ellipsis whitespace-nowrap text-xs font-medium text-muted-foreground"
        data-tauri-drag-region
      >
        {APP_DISPLAY_NAME}
      </span>
    </div>
  );
}
