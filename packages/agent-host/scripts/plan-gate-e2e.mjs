#!/usr/bin/env node
/**
 * Real-daemon end-to-end drive of the plan→build hold's gate. The daemon just
 * made the `plan` gate REAL — it was previously born vacuously `satisfied` with
 * `members:{}`; now a team with workers holds the lead's slot `open` until the
 * lead signs off with `gate plan`. This proves that transition end to end.
 *
 * Self-contained: spins up an ISOLATED daemon (own MOIDE_DIR_NAME + private tmux
 * socket) against a throwaway git repo, with a `claude` shim on PATH so members
 * spawn deterministically (the shim just stays alive; the harness drives the plan
 * marker via the generated `.moide/bin/gate` helper, exactly as the lead would).
 * Mirrors coord-e2e's harness — only the assertions differ:
 *
 *   1. plan born OPEN holding the lead's single `waiting` slot (team has workers),
 *   2. `gate plan` flips it satisfied (lead slot satisfied) — closes the regression,
 *   3. a lead-only team's plan is born vacuously satisfied (no slot to hold).
 *
 * The "▶ Plano liberado" send-keys side-effect (releaseWorkers) is NOT asserted
 * (that needs pane capture) — the gate-state transition in check 2 is the
 * observable proof. Run: `pnpm --filter @moide/agent-host plan-gate-e2e`
 * (needs macOS/Linux + a real tmux >= 3.2 on PATH; uses /opt/homebrew/bin).
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';

const DIR_NAME = `moide-e2e-${Math.random().toString(36).slice(2, 8)}`;
const REAL_BIN = '/opt/homebrew/bin';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-gate-e2e-'));
const repo = path.join(root, 'repo');
const shimDir = path.join(root, 'bin');
let daemon = null;
let ws = null;
const cleanups = [];

function log(step, msg) {
  console.log(`[plan-gate-e2e] ${step} ${msg}`);
}
function die(msg) {
  console.error(`[plan-gate-e2e] FAIL: ${msg}`);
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
    '  --version|-v) echo "2.0.0 (plan-gate-e2e shim)"; exit 0 ;;',
    '  mcp|update|doctor|config) exit 0 ;;',
    'esac',
    'exec sleep 1000000',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(shimDir, 'claude'), shim, { mode: 0o755 });

  execFileSync('git', ['init', '-q', '-b', 'main', repo], { env: childEnv(), timeout: 10_000 });
  git('config', 'user.email', 'e2e@moide.test');
  git('config', 'user.name', 'plan-gate e2e');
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
    daemon.stdout.on('data', (d) => process.env.PLAN_GATE_E2E_VERBOSE && process.stdout.write(`  d| ${d}`));
    daemon.stderr.on('data', (d) => process.env.PLAN_GATE_E2E_VERBOSE && process.stderr.write(`  d! ${d}`));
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

function onMessage(msg) {
  if (msg.type === 'team.created' || msg.type === 'team.updated') latestTeam = msg.team;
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

  // Team 1 — lead + worker: the plan gate must hold the lead until `gate plan`.
  const withWorkers = [
    { name: 'Lead', role: 'lead' },
    { name: 'Worker', role: 'worker' },
  ];
  send({
    type: 'team.create',
    requestId: 't1',
    name: 'plan squad',
    repoPath: repo,
    baseBranch: 'main',
    members: withWorkers.map((m) => ({ name: m.name, role: m.role, front: `frente ${m.name}` })),
  });
  const team = await waitFor(
    (t) =>
      t.members.length === 2 &&
      (t.gates ?? []).some((g) => g.kind === 'plan' && Object.keys(g.members).length === 1),
    'team.created with plan gate (holds lead)',
    30_000,
  );
  log('team', `created id=${team.id} branch=${team.branch}`);
  const slugOf = (name) => team.members.find((m) => m.name === name).slug;
  const leadSlug = slugOf('Lead');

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

  // Check 1: plan born OPEN holding exactly the lead's one waiting slot.
  const plan0 = gate(team, 'plan');
  if (!plan0) die('plan gate missing on a team with workers');
  if (plan0.state !== 'open') die(`plan should be born open with workers, got state=${plan0.state}`);
  const planKeys = Object.keys(plan0.members);
  if (planKeys.length !== 1) {
    die(`plan should hold exactly the lead (1 slot), got ${planKeys.length}: ${planKeys.join(', ')}`);
  }
  if (planKeys[0] !== leadSlug) die(`plan's single slot should be the lead (${leadSlug}), got ${planKeys[0]}`);
  if (plan0.members[leadSlug] !== 'waiting') {
    die(`lead's plan slot should be waiting, got ${plan0.members[leadSlug]}`);
  }
  log('assert', `plan born OPEN holding lead ${leadSlug}=waiting — regression closed ✓`);

  // Check 2: `gate plan` (the marker the lead writes) satisfies the plan gate.
  runGate(worktree, gatesDir, leadSlug, 'plan');
  const satisfied = await waitFor(
    (t) => gate(t, 'plan')?.state === 'satisfied',
    'plan satisfied after gate plan',
  );
  const plan1 = gate(satisfied, 'plan');
  if (plan1.members[leadSlug] !== 'satisfied') {
    die(`lead's plan slot should be satisfied after gate plan, got ${plan1.members[leadSlug]}`);
  }
  log('PASS', 'gate plan flipped plan → satisfied, lead slot satisfied ✓');

  // Check 3: a lead-only team (no workers) — plan is vacuously satisfied, no slot.
  send({
    type: 'team.create',
    requestId: 't2',
    name: 'plan solo',
    repoPath: repo,
    baseBranch: 'main',
    members: [{ name: 'Solo Lead', role: 'lead', front: 'frente Solo Lead' }],
  });
  const solo = await waitFor(
    (t) => t.members.length === 1 && (t.gates ?? []).some((g) => g.kind === 'plan'),
    'lead-only team.created with gates',
    30_000,
  );
  const planSolo = gate(solo, 'plan');
  if (!planSolo) die('plan gate missing on lead-only team');
  if (planSolo.state !== 'satisfied') {
    die(`lead-only plan should be born satisfied, got state=${planSolo.state}`);
  }
  const soloKeys = Object.keys(planSolo.members);
  if (soloKeys.length !== 0) {
    die(`lead-only plan should hold no slots, got ${soloKeys.length}: ${soloKeys.join(', ')}`);
  }
  log('PASS', 'lead-only plan born vacuously satisfied — nothing to hold ✓');

  console.log(
    '\n[plan-gate-e2e] ✅ ALL PASS — plan holds the lead, releases on gate plan, vacuous when lead-only',
  );
  teardown();
  process.exit(0);
}

process.on('SIGINT', () => {
  teardown();
  process.exit(1);
});
main().catch((e) => die(e.message));
