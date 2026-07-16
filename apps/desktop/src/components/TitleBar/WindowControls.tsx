import { useEffect, useRef, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Button } from '../ui/button';
import { RestoreIcon } from '../ui/icons/restore';
import { XIcon, type XIconHandle } from '../ui/icons/x';
import { MaximizeIcon, type MaximizeIconHandle } from '../ui/icons/maximize';
import { MinimizeIcon, type MinimizeIconHandle } from '../ui/icons/minimize';
import { titlebarBtn } from './styles';

interface Props {
  mac: boolean;
}

/** Button order follows OS convention: macOS puts close/minimize/zoom on the
 * left; Windows and Linux put minimize/maximize/close on the right (`ml-auto`
 * pushes the group there). */
export function WindowControls({ mac }: Props) {
  const [maximized, setMaximized] = useState(false);
  const minimizeIconRef = useRef<MinimizeIconHandle>(null);
  const maximizeIconRef = useRef<MaximizeIconHandle>(null);
  const closeIconRef = useRef<XIconHandle>(null);
  const win = getCurrentWindow();

  useEffect(() => {
    const effectWin = getCurrentWindow();
    let disposed = false;

    effectWin.isMaximized().then((m) => {
      if (!disposed) setMaximized(m);
    });
    const unlistenPromise = effectWin.onResized(() => {
      effectWin.isMaximized().then((m) => {
        if (!disposed) setMaximized(m);
      });
    });

    return () => {
      disposed = true;
      unlistenPromise.then((unlisten) => unlisten());
    };
  }, []);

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

  return (
    <div className={`flex flex-none items-center gap-0.5 ${mac ? '' : 'ml-auto'}`}>{controls}</div>
  );
}
