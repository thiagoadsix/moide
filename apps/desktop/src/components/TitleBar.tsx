import { useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { APP_DISPLAY_NAME } from '@moide/protocol';
import { isTauriEnv } from '../lib/daemon';
import { useI18n } from '../i18n/I18nProvider';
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
 * on — the sidebar fully retracts when collapsed, so its own toggle can't
 * live inside it; this is the one place that's always on screen.
 */
interface Props {
  sidebarCollapsed: boolean;
  onToggleSidebar(): void;
}

export function TitleBar({ sidebarCollapsed, onToggleSidebar }: Props) {
  const [maximized, setMaximized] = useState(false);
  const { t } = useI18n();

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

  const minimizeBtn = (
    <button key="minimize" className="titlebar-btn" aria-label="Minimize" onClick={() => win.minimize()}>
      <MinimizeIcon />
    </button>
  );
  const maximizeBtn = (
    <button
      key="maximize"
      className="titlebar-btn"
      aria-label={maximized ? 'Restore' : 'Maximize'}
      onClick={() => win.toggleMaximize()}
    >
      {maximized ? <RestoreIcon /> : <MaximizeIcon />}
    </button>
  );
  const closeBtn = (
    <button
      key="close"
      className="titlebar-btn titlebar-btn-close"
      aria-label="Close"
      onClick={() => win.close()}
    >
      <CloseIcon />
    </button>
  );

  const controls = mac ? [closeBtn, minimizeBtn, maximizeBtn] : [minimizeBtn, maximizeBtn, closeBtn];

  const sidebarToggle = (
    <button
      className="titlebar-btn"
      title={t('sidebar.toggle')}
      aria-label={t('sidebar.toggle')}
      aria-pressed={sidebarCollapsed}
      onClick={onToggleSidebar}
    >
      <PanelLeftIcon />
    </button>
  );

  return (
    <div className="titlebar" data-tauri-drag-region onDoubleClick={() => win.toggleMaximize()}>
      {mac ? (
        <>
          <div className="titlebar-controls titlebar-controls-leading">{controls}</div>
          {sidebarToggle}
        </>
      ) : (
        <>
          {sidebarToggle}
          <div className="titlebar-controls titlebar-controls-trailing">{controls}</div>
        </>
      )}
      <span className="titlebar-title" data-tauri-drag-region>
        {APP_DISPLAY_NAME}
      </span>
    </div>
  );
}
