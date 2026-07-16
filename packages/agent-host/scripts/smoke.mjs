#!/usr/bin/env node
/**
 * Headless smoke test for agent-host (no UI):
 *   1. reads daemon.json from configDir
 *   2. connects to the WebSocket with the token
 *   3. creates a `shell` session, sends an echo, and validates the PTY round-trip
 *   4. kills the session
 *
 * Usage: start the daemon (`pnpm dev` in this package) and run `pnpm smoke`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { APP_DIR_NAME } from '@moide/protocol';

function configDir() {
  const home = os.homedir();
  // Smoke is a dev tool: default to the DEV config dir (`<app>-dev`, where
  // `pnpm daemon`/`pnpm dev` publish daemon.json) so a bare `pnpm smoke` hits
  // the daemon you actually started. `MOIDE_DIR_NAME` still wins for smoking
  // a worktree instance (or prod, explicitly: MOIDE_DIR_NAME=moide).
  const dirName = process.env.MOIDE_DIR_NAME?.trim() || `${APP_DIR_NAME}-dev`;
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), dirName);
  }
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', dirName);
  }
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(home, '.config'), dirName);
}

const infoPath = path.join(configDir(), 'daemon.json');
if (!fs.existsSync(infoPath)) {
  console.error(`[smoke] FALHA: ${infoPath} não existe — o daemon está rodando?`);
  process.exit(1);
}
const info = JSON.parse(fs.readFileSync(infoPath, 'utf8'));

const MARK = `OI_COCKPIT_${Math.random().toString(36).slice(2, 8)}`;
const ws = new WebSocket(`ws://127.0.0.1:${info.port}/?token=${encodeURIComponent(info.token)}`);

let sessionId = null;
let output = '';
let killed = false;

const timeout = setTimeout(() => {
  console.error('[smoke] FALHA: timeout de 15s');
  process.exit(1);
}, 15000);

ws.on('message', (raw) => {
  const msg = JSON.parse(raw.toString());

  if (msg.type === 'hello') {
    const adapters = msg.adapters.map((a) => `${a.id}${a.available ? '✓' : '✗'}`).join(' ');
    console.log(`[smoke] hello ok · backend=${msg.backend} · adapters: ${adapters}`);
    ws.send(
      JSON.stringify({
        type: 'session.create',
        requestId: 'smoke-1',
        adapterId: 'shell',
        cols: 80,
        rows: 24,
      }),
    );
  } else if (msg.type === 'session.created') {
    sessionId = msg.session.id;
    console.log(`[smoke] sessão criada: ${msg.session.command}`);
    ws.send(JSON.stringify({ type: 'session.attach', sessionId, cols: 80, rows: 24 }));
    setTimeout(() => {
      ws.send(JSON.stringify({ type: 'session.input', sessionId, data: `echo ${MARK}\r` }));
    }, 400);
  } else if (
    (msg.type === 'session.output' || msg.type === 'session.replay') &&
    msg.sessionId === sessionId
  ) {
    output += msg.data;
    if (!killed && output.includes(MARK)) {
      killed = true;
      console.log('[smoke] eco recebido via PTY ✓ — encerrando a sessão');
      ws.send(JSON.stringify({ type: 'session.kill', sessionId }));
    }
  } else if (msg.type === 'session.exit' && msg.sessionId === sessionId) {
    clearTimeout(timeout);
    console.log(`[smoke] PASS · sessão encerrada (exit=${msg.exitCode})`);
    ws.close();
    process.exit(0);
  } else if (msg.type === 'error') {
    console.error(`[smoke] FALHA: ${msg.code} — ${msg.message}`);
    process.exit(1);
  }
});

ws.on('error', (err) => {
  console.error(`[smoke] FALHA: websocket — ${err.message}`);
  process.exit(1);
});
