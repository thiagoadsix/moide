import { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type { SessionInfo } from '@moide/protocol';
import type { DaemonClient } from '../../lib/daemon';
import { intentionallyKilledSessions } from '../../lib/killed-sessions';
import { useI18n } from '../../i18n/I18nProvider';
import { useTerminalPrefs } from '../../theme/TerminalPrefsProvider';
import { TerminalSkeleton } from './TerminalSkeleton';
import { MONO_STACK, TERMINAL_THEME } from './theme';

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
  const { fontSize, cursorBlink } = useTerminalPrefs();
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  /** Seeds new xterm instances with the current prefs without listing them as
   * create-effect deps — that would tear down the live PTY on every tweak; the
   * pref-change effect below applies later changes to the running instance. */
  const prefsRef = useRef({ fontSize, cursorBlink });
  prefsRef.current = { fontSize, cursorBlink };
  /** Covers the attach/replay gap with a skeleton so a freshly-opened or
   * just-restarted session shows something intentional instead of a blank
   * black pane while the PTY connects and its scrollback streams in. */
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    setReady(false);
    const markReady = () => setReady(true);
    /** Fallback: a session that legitimately emits nothing for a beat (or an
     * attach with an empty scrollback) shouldn't leave the skeleton stuck. */
    const readyTimer = setTimeout(markReady, 1500);

    const term = new XTerm({
      fontFamily: MONO_STACK,
      fontSize: prefsRef.current.fontSize,
      lineHeight: 1.25,
      cursorBlink: prefsRef.current.cursorBlink,
      scrollback: 8000,
      theme: TERMINAL_THEME,
    });
    termRef.current = term;
    const fit = new FitAddon();
    fitRef.current = fit;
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
        markReady();
      } else if (msg.type === 'session.output' && msg.sessionId === sessionId) {
        term.write(msg.data);
        markReady();
      } else if (msg.type === 'session.exit' && msg.sessionId === sessionId) {
        /** A deliberate kill (or clean exit) shouldn't dump a scary "exit
         * code" line — `.delete()` both checks and clears the flag. Inferring
         * "killed" from the code doesn't work: it varies by process (SIGHUP'd
         * Claude Code → 129, shell → 1), hence the explicit flag set when the
         * user triggers the kill. */
        const wasKilled = intentionallyKilledSessions.delete(sessionId);
        const label =
          wasKilled || msg.exitCode === null || msg.exitCode === 0
            ? tRef.current('panel.terminal.ended')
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
    /** `fit()` measures the container synchronously and throws if it's 0×0
     * mid-layout (pane split/collapse animation, tab switch). Uncaught inside
     * a rAF callback the browser drops it silently — xterm's cols/rows then
     * never get corrected, and since scrolling/rendering key off those
     * dimensions the terminal can look frozen despite a healthy PTY. Catching
     * keeps the next resize attempt clean instead of wedging the pipeline. */
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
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
      clearTimeout(readyTimer);
      client.send({ type: 'session.detach', sessionId });
      offMessage();
      dataDisposable.dispose();
      resizeDisposable.dispose();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a session change may recreate the terminal; `t` changing on locale switch must not tear down a live PTY
  }, [client, session.id]);

  /** Applies appearance-pref changes to the already-open terminal instead of
   * recreating it. Font size shifts cell metrics, so refit afterward to keep
   * xterm's cols/rows (and the PTY it drives) in step with the new size. */
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.fontSize = fontSize;
    term.options.cursorBlink = cursorBlink;
    try {
      fitRef.current?.fit();
    } catch (err) {
      console.warn('[terminal] fit() after pref change failed, will retry on next resize', err);
    }
  }, [fontSize, cursorBlink]);

  return (
    <div className="relative min-h-0 flex-1 bg-muted py-2.5 pr-1 pl-3">
      {/** FitAddon measures this element's clientHeight/Width directly — it
       * must carry no padding of its own, or FitAddon overshoots by the
       * padding size and the bottom row(s) render past the visible area,
       * clipped by the panel's overflow-hidden. Padding lives on the wrapper
       * above instead. */}
      <div ref={containerRef} className="h-full w-full [&_.xterm]:h-full" />
      {ready ? null : <TerminalSkeleton />}
    </div>
  );
}
