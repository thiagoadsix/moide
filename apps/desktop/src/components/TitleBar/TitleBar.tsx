import { getCurrentWindow } from '@tauri-apps/api/window';
import { APP_DISPLAY_NAME } from '@moide/protocol';
import { Logo } from '../glyphs';
import { INSTANCE_TAG, INSTANCE_COLOR } from '../../lib/instance';
import { isTauriEnv } from '../../lib/daemon';
import { WindowControls } from './WindowControls';
import { SidebarToggle } from './SidebarToggle';
import { isMacOS } from './platform';

/**
 * Fully custom title bar (native decorations disabled in tauri.conf.json)
 * so window chrome looks the same on macOS/Windows/Linux. The drag region
 * is opt-in per element via `data-tauri-drag-region` — buttons inside it
 * are excluded automatically since they don't carry that attribute.
 * The sidebar toggle sits next to whichever side the window controls are on.
 */
export function TitleBar() {
  if (!isTauriEnv()) return null;
  const win = getCurrentWindow();
  const mac = isMacOS();

  return (
    <div
      className="relative flex h-9 flex-none select-none items-center bg-background px-2"
      data-tauri-drag-region
      onDoubleClick={() => win.toggleMaximize()}
    >
      {mac ? (
        <>
          <WindowControls mac />
          <SidebarToggle />
        </>
      ) : (
        <>
          <SidebarToggle />
          <WindowControls mac={false} />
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
