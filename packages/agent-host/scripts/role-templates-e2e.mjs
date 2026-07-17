#!/usr/bin/env node
/**
 * Real-daemon acceptance for the role-template thread (TEAM-08).
 *
 * Proves the three-tier role-instruction contract end-to-end, over the real
 * WebSocket, against an ISOLATED daemon (own MOIDE_DIR_NAME + private tmux
 * socket) — the exact bootstrap recipe from compose-e2e.mjs / coord-e2e.mjs, so
 * this runs in the same Orca/tmux environment (needs a real tmux >= 3.2, uses
 * /opt/homebrew/bin). The harness (daemon lifecycle, WS plumbing, teardown) is
 * copied verbatim from compose-e2e.mjs; only the assertions differ.
 *
 * Each member's `renderedInstruction` — the role template resolved + variable-
 * substituted by the daemon at spawn time — is read straight off
 * `TeamInfo.members[]` (via `team.created` / `team.list`). No agent CLI has to
 * consume the instruction; the daemon-computed string IS the thing under test:
 *
 *   1. GLOBAL reaches the worker    — settings.update roleInstructions.worker
 *      -> team.create -> worker's renderedInstruction carries the custom text
 *         with {{name}}/{{ownedPaths}} substituted to concrete values.
 *   2. PER-TEAM beats GLOBAL         — team.create with its own roleInstructions
 *      -> that worker's renderedInstruction uses the per-team text, not global.
 *   3. FROZEN on a live team         — editing the global template afterwards
 *      never rewrites an already-created team's member (persisted verbatim).
 *
 * The `claude` shim is kept on PATH only because team.create spawns members
 * through the claude-code adapter; none of the assertions touch the agent.
 *
 * Run: `pnpm --filter @moide/agent-host role-templates-e2e`
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';

const DIR_NAME = `moide-roletpl-e2e-${Math.random().toString(36).slice(2, 8)}`;
const REAL_BIN = '/opt/homebrew/bin';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'roletpl-e2e-'));
const repo = path.join(root, 'repo');
const shimDir = path.join(root, 'bin');
let daemon = null;
let ws = null;
const cleanups = [];

/** The template strings each check plants and looks for. The global/changed
 * ones carry `{{vars}}` so check 1 can prove substitution; the per-team one is
 * flat so check 2 asserts it verbatim. */
const GLOBAL_WORKER_TPL = '# CUSTOM-WORKER for {{name}} owns {{ownedPaths}}';
const TEAM_OVERRIDE_TPL = '# TEAM-OVERRIDE worker';
const CHANGED_WORKER_TPL = '# CHANGED worker';
const WORKER1_PATHS = 'packages/agent-host/src/solo.ts';
const WORKER2_PATHS = 'packages/agent-host/src/duo.ts';

function log(step, msg) {
  console.log(`[role-templates-e2e] ${step} ${msg}`);
}
function die(msg) {
  console.error(`[role-templates-e2e] FAIL: ${msg}`);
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
    '  --version|-v) echo "2.0.0 (role-templates-e2e shim)"; exit 0 ;;',
    '  mcp|update|doctor|config) exit 0 ;;',
    'esac',
    'exec sleep 1000000',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(shimDir, 'claude'), shim, { mode: 0o755 });

  execFileSync('git', ['init', '-q', '-b', 'main', repo], { env: childEnv(), timeout: 10_000 });
  git('config', 'user.email', 'e2e@moide.test');
  git('config', 'user.name', 'role-templates e2e');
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
    daemon.stdout.on('data', (d) => process.env.ROLE_TEMPLATES_E2E_VERBOSE && process.stdout.write(`  d| ${d}`));
    daemon.stderr.on('data', (d) => process.env.ROLE_TEMPLATES_E2E_VERBOSE && process.stderr.write(`  d! ${d}`));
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
function onMessage(msg) {
  for (const l of [...listeners]) l(msg);
}
function send(obj) {
  ws.send(JSON.stringify(obj));
}
function once(pred, label, ms = 20_000) {
  return new Promise((resolve, reject) => {
    const to = setTimeout(() => {
      listeners.delete(l);
      reject(new Error(`timeout waiting for ${label}`));
    }, ms);
    const l = (m) => {
      if (pred(m)) {
        clearTimeout(to);
        listeners.delete(l);
        resolve(m);
      }
    };
    listeners.add(l);
  });
}

/** Pull one worker member's daemon-rendered instruction off a team, asserting
 * the roster shape as it goes — the single field every check reads. */
function workerRendered(team, workerName) {
  const member = team?.members?.find((m) => m.name === workerName);
  if (!member) die(`team ${team?.name} is missing worker member ${workerName}`);
  if (member.role !== 'worker') die(`member ${workerName} has role ${member.role}, expected worker`);
  return member.renderedInstruction ?? '';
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

  /** hello carries the full AppSettings the client keeps locally; settings.update
   * REPLACES the whole object (no server-side merge), so every update sends this
   * base with only roleInstructions swapped — exactly how the client behaves. */
  const baseSettings = hello.settings;
  if (!baseSettings) die('hello did not carry settings');

  function updateWorkerTemplate(workerTpl, label) {
    send({ type: 'settings.update', settings: { ...baseSettings, roleInstructions: { worker: workerTpl } } });
    return once(
      (m) => m.type === 'settings.updated' && m.settings?.roleInstructions?.worker === workerTpl,
      label,
    );
  }

  await updateWorkerTemplate(GLOBAL_WORKER_TPL, 'settings.updated (global worker template)');
  send({
    type: 'team.create',
    requestId: 'c1',
    name: 'role tpl one',
    repoPath: repo,
    baseBranch: 'main',
    members: [
      { name: 'Lead', role: 'lead', front: 'Coordinate the front and commit.' },
      { name: 'W1', role: 'worker', front: 'Implement the solo front.', ownedPaths: WORKER1_PATHS },
    ],
  });
  const created1 = await once((m) => m.type === 'team.created' && m.requestId === 'c1', 'team.created (team1)', 30_000);
  const team1 = created1.team;
  const rendered1 = workerRendered(team1, 'W1');
  if (!rendered1.includes('CUSTOM-WORKER')) {
    die(`check 1: global template did not reach the worker: ${JSON.stringify(rendered1)}`);
  }
  if (rendered1.includes('{{name}}') || rendered1.includes('{{ownedPaths}}')) {
    die(`check 1: template vars left unsubstituted (literal {{...}} present): ${JSON.stringify(rendered1)}`);
  }
  if (!rendered1.includes('W1') || !rendered1.includes(WORKER1_PATHS)) {
    die(`check 1: vars did not render to concrete values (want W1 + ${WORKER1_PATHS}): ${JSON.stringify(rendered1)}`);
  }
  log('PASS', `check 1: global role template reached worker, {{name}}/{{ownedPaths}} rendered: ${JSON.stringify(rendered1)} ✓`);

  send({
    type: 'team.create',
    requestId: 'c2',
    name: 'role tpl two',
    repoPath: repo,
    baseBranch: 'main',
    roleInstructions: { worker: TEAM_OVERRIDE_TPL },
    members: [
      { name: 'Lead', role: 'lead', front: 'Coordinate the front and commit.' },
      { name: 'W2', role: 'worker', front: 'Implement the second front.', ownedPaths: WORKER2_PATHS },
    ],
  });
  const created2 = await once((m) => m.type === 'team.created' && m.requestId === 'c2', 'team.created (team2)', 30_000);
  const rendered2 = workerRendered(created2.team, 'W2');
  if (!rendered2.includes('TEAM-OVERRIDE')) {
    die(`check 2: per-team override did not reach the worker: ${JSON.stringify(rendered2)}`);
  }
  if (rendered2.includes('CUSTOM-WORKER')) {
    die(`check 2: global template leaked past the per-team override: ${JSON.stringify(rendered2)}`);
  }
  log('PASS', `check 2: per-team override beat the global template: ${JSON.stringify(rendered2)} ✓`);

  await updateWorkerTemplate(CHANGED_WORKER_TPL, 'settings.updated (changed worker template)');
  send({ type: 'team.list', requestId: 'l1' });
  const listed = await once((m) => m.type === 'team.list.result' && m.requestId === 'l1', 'team.list.result');
  const team1Again = listed.teams.find((t) => t.id === team1.id);
  if (!team1Again) die(`check 3: team1 ${team1.id} vanished from team.list`);
  const rendered1After = workerRendered(team1Again, 'W1');
  if (rendered1After !== rendered1) {
    die(
      `check 3: FROZEN INVARIANT VIOLATED — team1 worker instruction changed after editing the global template.\n` +
        `  before: ${JSON.stringify(rendered1)}\n  after:  ${JSON.stringify(rendered1After)}`,
    );
  }
  if (rendered1After.includes('CHANGED')) {
    die(`check 3: team1 worker picked up the changed global template: ${JSON.stringify(rendered1After)}`);
  }
  log('PASS', 'check 3: editing the global template left team1 renderedInstruction frozen ✓');

  console.log(
    '\n[role-templates-e2e] ✅ ALL PASS — role-template thread: global reaches worker (vars rendered), per-team overrides global, frozen on a live team (TEAM-08)',
  );
  teardown();
  process.exit(0);
}

process.on('SIGINT', () => {
  teardown();
  process.exit(1);
});
main().catch((e) => die(e.message));
