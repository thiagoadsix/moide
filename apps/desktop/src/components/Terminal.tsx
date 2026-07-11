import { useEffect, useRef } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type { SessionInfo } from '@moide/protocol';
import type { DaemonClient } from '../lib/daemon';
import { useI18n } from '../i18n/I18nProvider';

/** Neutral terminal palette matching the app's grayscale tokens — no accent
 * color, cursor included (see styles.css `:root`). */
const TERMINAL_THEME = {
  background: '#131315',
  foreground: '#e8e8ea',
  cursor: '#e8e8ea',
  cursorAccent: '#131315',
  selectionBackground: '#2c2c30',
  black: '#131315',
  brightBlack: '#8a8a90',
};

const MONO_STACK =
  'ui-monospace, "JetBrains Mono", "Cascadia Code", "SF Mono", Menlo, Consolas, monospace';

interface Props {
  client: DaemonClient;
  session: SessionInfo;
}

export function TerminalView({ client, session }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const statusRef = useRef(session.status);
  statusRef.current = session.status;
  const { t } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const term = new XTerm({
      fontFamily: MONO_STACK,
      fontSize: 13,
      lineHeight: 1.25,
      cursorBlink: true,
      scrollback: 8000,
      theme: TERMINAL_THEME,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(container);
    try {
      fit.fit();
    } catch (err) {
      console.warn('[terminal] initial fit() failed, will retry on next resize', err);
    }
    term.focus();

    const sessionId = session.id;
    client.send({ type: 'session.attach', sessionId, cols: term.cols, rows: term.rows });

    const offMessage = client.onMessage((msg) => {
      if (msg.type === 'session.replay' && msg.sessionId === sessionId) {
        term.write(msg.data);
      } else if (msg.type === 'session.output' && msg.sessionId === sessionId) {
        term.write(msg.data);
      } else if (msg.type === 'session.exit' && msg.sessionId === sessionId) {
        const label =
          msg.exitCode === null
            ? tRef.current('panel.terminal.exited')
            : tRef.current('panel.terminal.exitedWithCode', { code: msg.exitCode });
        term.write(`\r\n\x1b[2m[${label}]\x1b[0m\r\n`);
      }
    });

    const dataDisposable = term.onData((data) => {
      if (statusRef.current === 'exited') return;
      client.send({ type: 'session.input', sessionId, data });
    });

    const resizeDisposable = term.onResize(({ cols, rows }) => {
      client.send({ type: 'session.resize', sessionId, cols, rows });
    });

    let raf = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        // `fit()` measures the container synchronously and throws if it's
        // 0×0 (or mid-layout-transition) at that exact instant — a pane
        // split/collapse animation, a tab switch, anything that resizes
        // this element around the same tick. Uncaught, that exception
        // happens inside a rAF callback, which the browser silently drops
        // (console only) — xterm's cols/rows then never get corrected for
        // the new size, and since scrolling/rendering both key off those
        // dimensions, the terminal can be left looking frozen (no scroll,
        // no visible response to input) despite the PTY underneath being
        // completely fine. Catching it here means the *next* resize still
        // gets a clean attempt instead of the pipeline staying wedged.
        try {
          fit.fit();
        } catch (err) {
          console.warn('[terminal] fit() failed, will retry on next resize', err);
        }
      });
    });
    observer.observe(container);

    return () => {
      observer.disconnect();
      cancelAnimationFrame(raf);
      client.send({ type: 'session.detach', sessionId });
      offMessage();
      dataDisposable.dispose();
      resizeDisposable.dispose();
      term.dispose();
    };
    // Only recreate the terminal when the selected session changes — `t`
    // changing on locale switch shouldn't tear down a live PTY connection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, session.id]);

  return (
    <div className="min-h-0 flex-1 bg-muted py-2.5 pr-1 pl-3">
      {/* FitAddon measures this element's clientHeight/Width directly — it
       * must carry no padding of its own, or FitAddon overshoots by the
       * padding size and the bottom row(s) render past the visible area,
       * clipped by the panel's own overflow-hidden. Padding lives on the
       * wrapper above instead. */}
      <div ref={containerRef} className="h-full w-full [&_.xterm]:h-full" />
    </div>
  );
}
