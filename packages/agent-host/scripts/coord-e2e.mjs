#!/usr/bin/env node
/**
 * Real-daemon end-to-end drive of etapa-4/4b coordination (4b T7).
 *
 * Self-contained: spins up an ISOLATED daemon (own MOIDE_DIR_NAME + private tmux
 * socket) against a throwaway git repo, with a `claude` shim on PATH so team
 * members spawn deterministically (the shim just stays alive; the harness drives
 * the gate markers via the generated `.moide/bin/gate` helper, exactly as a real
 * agent would). Asserts the whole lifecycle over the WebSocket:
 *
 *   build waits on lead + 2 workers -> both workers done, build STILL OPEN until
 *   the lead signs (HARD-08) -> lead done, build satisfied (HARD-01 + HARD-08)
 *   -> reject a front reopens it -> re-satisfy -> reviewer approve -> merge lands.
 *
 * The names deliberately contain spaces/accents ("API Worker", "Revisão") to
 * prove the slug fix (4b HARD-01): the marker the helper writes matches the slot
 * the daemon holds. (The `failed-<slug>` durability path (HARD-03) and the
 * pane-died accelerator are covered by gates.test.ts + the daemon logic; driving
 * them here needs a crash-simulating shim + daemon restart, left as a manual
 * follow-on.) Run: `pnpm --filter @moide/agent-host coord-e2e`
 * (needs macOS/Linux + a real tmux >= 3.2 on PATH; uses /opt/homebrew/bin).
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';

const DIR_NAME = `moide-e2e-${Math.random().toString(36).slice(2, 8)}`;
const REAL_BIN = '/opt/homebrew/bin';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coord-e2e-'));
const repo = path.join(root, 'repo');
const shimDir = path.join(root, 'bin');
let daemon = null;
let ws = null;
const cleanups = [];

function log(step, msg) {
  console.log(`[coord-e2e] ${step} ${msg}`);
}
function die(msg) {
  console.error(`[coord-e2e] FAIL: ${msg}`);
  teardown();
  process.exit(1);
}
function teardown() {
  try {
    ws?.close();
  } catch {}
  for (const fn of cleanups.reverse()) {
    try {
      fn();
    } catch {}
  }
  try {
    daemon?.kill('SIGTERM');
  } catch {}
  try {
    execFileSync('tmux', ['-L', DIR_NAME, 'kill-server'], { env: childEnv(), timeout: 5000 });
  } catch {}
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {}
  try {
    fs.rmSync(configDir(), { recursive: true, force: true });
  } catch {}
}

function childEnv() {
  const env = { ...process.env };
  delete env.TMUX;
  delete env.TMUX_PANE;
  env.PATH = `${shimDir}:${REAL_BIN}:${process.env.PATH}`;
  env.MOIDE_DIR_NAME = DIR_NAME;
  return env;
}
function configDir() {
  const home = os.homedir();
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', DIR_NAME);
  }
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(home, '.config'), DIR_NAME);
}
function git(...args) {
  execFileSync('git', ['-C', repo, ...args], { env: childEnv(), timeout: 10_000 });
}

function setup() {
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(shimDir, { recursive: true });
  const shim = [
    '#!/bin/sh',
    'case "$1" in',
    '  --version|-v) echo "2.0.0 (coord-e2e shim)"; exit 0 ;;',
    '  mcp|update|doctor|config) exit 0 ;;',
    'esac',
    'exec sleep 1000000',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(shimDir, 'claude'), shim, { mode: 0o755 });

  execFileSync('git', ['init', '-q', '-b', 'main', repo], { env: childEnv(), timeout: 10_000 });
  git('config', 'user.email', 'e2e@moide.test');
  git('config', 'user.name', 'coord e2e');
  fs.writeFileSync(path.join(repo, 'README.md'), '# e2e\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  log('setup', `repo=${repo} dir=${DIR_NAME}`);
}

function startDaemon() {
  return new Promise((resolve) => {
    const agentHost = path.resolve(new URL('..', import.meta.url).pathname);
    daemon = spawn('pnpm', ['exec', 'tsx', 'src/index.ts'], {
      cwd: agentHost,
      env: childEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    daemon.stdout.on('data', (d) => process.env.COORD_E2E_VERBOSE && process.stdout.write(`  d| ${d}`));
    daemon.stderr.on('data', (d) => process.env.COORD_E2E_VERBOSE && process.stderr.write(`  d! ${d}`));
    const infoPath = path.join(configDir(), 'daemon.json');
    const deadline = Date.now() + 30_000;
    const poll = setInterval(() => {
      if (fs.existsSync(infoPath)) {
        clearInterval(poll);
        const info = JSON.parse(fs.readFileSync(infoPath, 'utf8'));
        log('daemon', `up port=${info.port}`);
        resolve(info);
      } else if (Date.now() > deadline) {
        clearInterval(poll);
        die('daemon did not publish daemon.json within 30s');
      }
    }, 250);
  });
}

const listeners = new Set();
let latestTeam = null;
const results = new Map();

function onMessage(msg) {
  if (msg.type === 'team.created' || msg.type === 'team.updated') latestTeam = msg.team;
  if (msg.type === 'team.merge.result') results.set('merge', msg);
  if (msg.type === 'workspace.list.result') results.set(`ws:${msg.requestId}`, msg);
  for (const l of [...listeners]) l(msg);
}
function send(obj) {
  ws.send(JSON.stringify(obj));
}
function waitFor(pred, label, ms = 15_000) {
  return new Promise((resolve, reject) => {
    if (latestTeam && pred(latestTeam)) return resolve(latestTeam);
    const to = setTimeout(() => {
      listeners.delete(l);
      reject(new Error(`timeout waiting for ${label}`));
    }, ms);
    const l = () => {
      if (latestTeam && pred(latestTeam)) {
        clearTimeout(to);
        listeners.delete(l);
        resolve(latestTeam);
      }
    };
    listeners.add(l);
  });
}
function gate(team, kind) {
  return team.gates.find((g) => g.kind === kind);
}

function runGate(worktree, gatesDir, memberSlug, ...args) {
  execFileSync(path.join(worktree, '.moide', 'bin', 'gate'), args, {
    env: { ...childEnv(), MOIDE_MEMBER_SLUG: memberSlug, MOIDE_GATES_DIR: gatesDir },
    timeout: 10_000,
  });
}

async function main() {
  setup();
  const info = await startDaemon();
  cleanups.push(() => daemon?.kill('SIGKILL'));

  ws = new WebSocket(`ws://127.0.0.1:${info.port}/?token=${encodeURIComponent(info.token)}`);
  await new Promise((res, rej) => {
    ws.on('open', res);
    ws.on('error', (e) => rej(e));
  });
  ws.on('message', (raw) => onMessage(JSON.parse(raw.toString())));
  const hello = await new Promise((res) => {
    const l = (m) => {
      if (m.type === 'hello') {
        listeners.delete(l);
        res(m);
      }
    };
    listeners.add(l);
  });
  if (hello.backend !== 'tmux') die(`need tmux backend, got ${hello.backend}`);
  const claude = hello.adapters.find((a) => a.id === 'claude-code');
  if (!claude?.available) die('claude-code adapter not available (shim not detected)');
  log('hello', `backend=tmux claude=${claude.version}`);

  const members = [
    { name: 'Lead', role: 'lead' },
    { name: 'API Worker', role: 'worker' },
    { name: 'Front End', role: 'worker' },
    { name: 'Revisão', role: 'reviewer' },
  ];
  send({
    type: 'team.create',
    requestId: 't1',
    name: 'e2e squad',
    repoPath: repo,
    baseBranch: 'main',
    members: members.map((m) => ({ name: m.name, role: m.role, front: `frente ${m.name}` })),
  });
  const team = await waitFor(
    (t) =>
      t.members.length === 4 &&
      (t.gates ?? []).some((g) => g.kind === 'build' && Object.keys(g.members).length === 3),
    'team.created with gates (build waits on 3)',
    30_000,
  );
  log('team', `created id=${team.id} branch=${team.branch}`);
  const slugOf = (name) => team.members.find((m) => m.name === name).slug;

  send({ type: 'workspace.list', requestId: 'wl1' });
  const wl = await new Promise((res) => {
    const l = (m) => {
      if (m.type === 'workspace.list.result' && m.requestId === 'wl1') {
        listeners.delete(l);
        res(m);
      }
    };
    listeners.add(l);
  });
  const workspace = wl.workspaces.find((w) => w.id === team.workspaceId);
  if (!workspace) die('workspace for team not found');
  const worktree = workspace.worktreePath;
  const gatesDir = path.join(worktree, '.moide', 'gates');
  log('worktree', worktree);

  const build0 = gate(team, 'build');
  const buildKeys = Object.keys(build0.members);
  if (buildKeys.length !== 3) die(`build gate should hold lead+2 workers (3), got ${buildKeys.length}`);
  log('assert', `build waits on ${buildKeys.join(', ')} (lead-inclusive ✓)`);

  runGate(worktree, gatesDir, slugOf('API Worker'), 'done');
  await waitFor((t) => gate(t, 'build').members[slugOf('API Worker')] === 'satisfied', 'API Worker done');
  runGate(worktree, gatesDir, slugOf('Front End'), 'done');
  await waitFor((t) => gate(t, 'build').state === 'open', 'build still open (lead outstanding)');
  log('assert', 'both workers done, build still OPEN — lead must sign off ✓');
  runGate(worktree, gatesDir, slugOf('Lead'), 'done');
  await waitFor((t) => gate(t, 'build').state === 'satisfied', 'build satisfied (lead signed)');
  log('PASS', 'build gate satisfied with lead + tricky-named workers (HARD-01 + HARD-08) ✓');

  runGate(worktree, gatesDir, slugOf('API Worker'), 'reject', slugOf('API Worker'));
  await waitFor(
    (t) => gate(t, 'build').state === 'open' && gate(t, 'build').members[slugOf('API Worker')] === 'waiting',
    'build reopened by reject',
  );
  log('PASS', 'reject reopened the front (cyclic coordination) ✓');
  runGate(worktree, gatesDir, slugOf('API Worker'), 'done');
  await waitFor((t) => gate(t, 'build').state === 'satisfied', 're-satisfied after reject');

  runGate(worktree, gatesDir, slugOf('Revisão'), 'approve');
  await waitFor((t) => gate(t, 'review').state === 'satisfied', 'review satisfied');
  log('PASS', 'reviewer approved, review gate satisfied ✓');

  fs.writeFileSync(path.join(worktree, 'work.txt'), 'team work landed\n');
  execFileSync('git', ['-C', worktree, 'add', 'work.txt'], { env: childEnv(), timeout: 10_000 });
  execFileSync('git', ['-C', worktree, 'commit', '-q', '-m', 'team work'], {
    env: childEnv(),
    timeout: 10_000,
  });

  send({ type: 'team.merge', requestId: 'm1', teamId: team.id });
  const merge = await new Promise((res) => {
    const l = (m) => {
      if (m.type === 'team.merge.result') {
        listeners.delete(l);
        res(m);
      }
    };
    listeners.add(l);
  });
  if (!merge.ok) die(`merge blocked: ${merge.reason}`);
  const logOut = execFileSync('git', ['-C', repo, 'log', '--oneline', 'main'], {
    env: childEnv(),
    encoding: 'utf8',
  });
  if (!/e2e squad|Merge|team\//i.test(logOut)) die('team branch not found in base log after merge');
  log('PASS', 'merge landed team branch into main ✓');

  console.log('\n[coord-e2e] ✅ ALL PASS — coordination lifecycle green end-to-end');
  teardown();
  process.exit(0);
}

process.on('SIGINT', () => {
  teardown();
  process.exit(1);
});
main().catch((e) => die(e.message));
