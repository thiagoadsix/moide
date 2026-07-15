import { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type { SessionInfo } from '@moide/protocol';
import type { DaemonClient } from '../lib/daemon';
import { intentionallyKilledSessions } from '../lib/killed-sessions';
import { useI18n } from '../i18n/I18nProvider';
import { useTerminalPrefs } from '../theme/TerminalPrefsProvider';
import { Skeleton } from './ui/skeleton';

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
  const { fontSize, cursorBlink } = useTerminalPrefs();
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  // Seed the xterm instance from the current prefs on (re)creation. Held in a
  // ref so the create-effect can read the latest values without listing them
  // as deps (which would tear down and recreate the live PTY on every tweak);
  // the separate effect below applies later changes to the running instance.
  const prefsRef = useRef({ fontSize, cursorBlink });
  prefsRef.current = { fontSize, cursorBlink };
  // Covers the attach/replay gap with a skeleton so a freshly-opened or
  // just-restarted session shows something intentional instead of a blank
  // black pane while the PTY connects and its scrollback streams in.
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    setReady(false);
    const markReady = () => setReady(true);
    // Fallback: a session that legitimately emits nothing for a beat (or an
    // attach with an empty scrollback) shouldn't leave the skeleton stuck.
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
        // A deliberate kill (or a clean exit) shouldn't dump a scary "exit
        // code" line — `.delete()` both checks and clears the flag. The code
        // is kept only for a genuine non-zero crash, where it's the useful
        // part. Inferring "killed" from the code doesn't work: it varies by
        // process (SIGHUP'd Claude Code → 129, shell → 1), hence the explicit
        // flag set when the user triggers the kill.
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
      clearTimeout(readyTimer);
      client.send({ type: 'session.detach', sessionId });
      offMessage();
      dataDisposable.dispose();
      resizeDisposable.dispose();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
    // Only recreate the terminal when the selected session changes — `t`
    // changing on locale switch shouldn't tear down a live PTY connection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, session.id]);

  // Apply appearance-pref changes to the already-open terminal instead of
  // recreating it. Font size shifts cell metrics, so refit afterward to keep
  // xterm's cols/rows (and the PTY it drives) in step with the new size.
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
      {/* FitAddon measures this element's clientHeight/Width directly — it
       * must carry no padding of its own, or FitAddon overshoots by the
       * padding size and the bottom row(s) render past the visible area,
       * clipped by the panel's own overflow-hidden. Padding lives on the
       * wrapper above instead. */}
      <div ref={containerRef} className="h-full w-full [&_.xterm]:h-full" />
      {ready ? null : <TerminalSkeleton />}
    </div>
  );
}

/** Placeholder shown over the terminal while a session attaches — a few
 * pulsing, staggered lines that read as "content loading" without pretending
 * to be real output. `bg-card` (one step lighter than the terminal's
 * `bg-muted`) keeps the bars visible against the dark background. */
function TerminalSkeleton() {
  const widths = [46, 72, 34, 61, 52, 40, 66];
  return (
    <div
      className="pointer-events-none absolute inset-0 flex flex-col gap-2.5 bg-muted px-3 py-2.5"
      aria-hidden
    >
      {widths.map((w, i) => (
        <Skeleton
          key={i}
          className="h-3 flex-none rounded bg-card"
          style={{ width: `${w}%`, animationDelay: `${i * 90}ms` }}
        />
      ))}
    </div>
  );
}
