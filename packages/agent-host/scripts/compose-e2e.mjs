#!/usr/bin/env node
/**
 * Real-daemon acceptance for etapa-5 auto-composition (COMP-02).
 *
 * Proves the deterministic-composition payoff end-to-end, over the real
 * WebSocket, against an ISOLATED daemon (own MOIDE_DIR_NAME + private tmux
 * socket) — the exact bootstrap recipe from coord-e2e.mjs, so this runs in the
 * same Orca/tmux environment (needs a real tmux >= 3.2, uses /opt/homebrew/bin):
 *
 *   tlc `tasks.md` with 2 disjoint fronts
 *     -> team.suggest (context = [that file])
 *        -> team.suggestion { source: 'deterministic', workers carry ownedPaths + taskRefs }
 *           -> team.create from those workers (+ lead + reviewer)
 *              -> each created member's ownedPaths === what the plan produced.  ← keystone
 *
 * `source === 'deterministic'` is airtight proof NO agent CLI was consulted: that
 * value is produced ONLY by `composeFromTasks` (lib/compose-tasks.ts), which
 * `suggestTeam` returns from BEFORE it ever resolves an agent binary. The `claude`
 * shim is kept on PATH only because team.create still spawns members through the
 * claude-code adapter; the suggest step never touches it.
 *
 * A sibling of coord-e2e.mjs (not an extension) so the green coordination
 * lifecycle harness stays byte-for-byte untouched.
 *
 * Run: `pnpm --filter @moide/agent-host compose-e2e`
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';

const DIR_NAME = `moide-compose-e2e-${Math.random().toString(36).slice(2, 8)}`;
const REAL_BIN = '/opt/homebrew/bin';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'compose-e2e-'));
const repo = path.join(root, 'repo');
const shimDir = path.join(root, 'bin');
let daemon = null;
let ws = null;
const cleanups = [];

/** The two disjoint fronts the fixture must split into — coarse owner key
 * (`packages/agent-host` vs `apps/desktop`), the exact owned path, and the task
 * that carries it. Mirrors the real tasks.md `### Tn:` / `**Where**:` shape. */
const EXPECTED = [
  { key: 'packages/agent-host', ownedPath: 'packages/agent-host/src/foo.ts', taskRef: 'T1' },
  { key: 'apps/desktop', ownedPath: 'apps/desktop/src/bar.tsx', taskRef: 'T2' },
];

const FIXTURE_TASKS = [
  '# Compose acceptance Tasks (etapa-5 fixture)',
  '',
  '## Task Breakdown',
  '',
  '### T1: Daemon-side foo',
  '**What**: Add a foo helper to the daemon.',
  '**Where**: `packages/agent-host/src/foo.ts`',
  '**Depends on**: E4 (gates.ts)',
  '',
  '### T2: Desktop-side bar',
  '**What**: Add a bar panel to the desktop UI.',
  '**Where**: `apps/desktop/src/bar.tsx`',
  '**Depends on**: E1 (team core)',
  '',
].join('\n');

function log(step, msg) {
  console.log(`[compose-e2e] ${step} ${msg}`);
}
function die(msg) {
  console.error(`[compose-e2e] FAIL: ${msg}`);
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
    '  --version|-v) echo "2.0.0 (compose-e2e shim)"; exit 0 ;;',
    '  mcp|update|doctor|config) exit 0 ;;',
    'esac',
    'exec sleep 1000000',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(shimDir, 'claude'), shim, { mode: 0o755 });

  execFileSync('git', ['init', '-q', '-b', 'main', repo], { env: childEnv(), timeout: 10_000 });
  git('config', 'user.email', 'e2e@moide.test');
  git('config', 'user.name', 'compose e2e');
  fs.writeFileSync(path.join(repo, 'README.md'), '# e2e\n');
  fs.writeFileSync(path.join(repo, 'tasks.md'), FIXTURE_TASKS);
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
    daemon.stdout.on('data', (d) => process.env.COMPOSE_E2E_VERBOSE && process.stdout.write(`  d| ${d}`));
    daemon.stderr.on('data', (d) => process.env.COMPOSE_E2E_VERBOSE && process.stderr.write(`  d! ${d}`));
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

  const tasksPath = path.join(repo, 'tasks.md');
  send({ type: 'team.suggest', requestId: 's1', repoPath: repo, context: [tasksPath], locale: 'en' });
  const suggestion = await once(
    (m) => m.type === 'team.suggestion' && m.requestId === 's1',
    'team.suggestion',
  );

  if (suggestion.source !== 'deterministic') {
    die(`expected deterministic composition, got source=${suggestion.source} (agent CLI was consulted)`);
  }
  log('PASS', 'team.suggest resolved via deterministic composition — no agent CLI consulted ✓');

  const workers = suggestion.workers ?? [];
  if (workers.length !== 2) die(`expected 2 worker fronts, got ${workers.length}`);
  for (const exp of EXPECTED) {
    const worker = workers.find((w) => (w.ownedPaths ?? '').includes(exp.ownedPath));
    if (!worker) die(`no worker owns ${exp.ownedPath}; got ${JSON.stringify(workers.map((w) => w.ownedPaths))}`);
    if (!(worker.ownedPaths ?? '').includes(exp.key)) {
      die(`worker for ${exp.ownedPath} missing owner key ${exp.key}: ${worker.ownedPaths}`);
    }
    if (!(worker.taskRefs ?? []).includes(exp.taskRef)) {
      die(`worker for ${exp.ownedPath} missing taskRef ${exp.taskRef}: ${JSON.stringify(worker.taskRefs)}`);
    }
    if ((worker.taskRefs ?? []).length === 0) die(`worker for ${exp.ownedPath} has empty taskRefs`);
  }
  log('PASS', `2 disjoint fronts parsed: ${workers.map((w) => `${w.name}[${w.ownedPaths}]`).join(' | ')} ✓`);

  const members = [
    { name: 'Lead', role: 'lead', front: 'Coordinate the fronts and commit.' },
    ...workers.map((w) => ({ name: w.name, role: 'worker', front: w.front, ownedPaths: w.ownedPaths })),
    { name: 'Reviewer', role: 'reviewer', front: 'Verify each front diff.' },
  ];
  send({
    type: 'team.create',
    requestId: 'c1',
    name: 'compose squad',
    repoPath: repo,
    baseBranch: 'main',
    members,
  });
  const created = await once(
    (m) => m.type === 'team.created' && m.requestId === 'c1',
    'team.created',
    30_000,
  );
  const team = created.team;
  if (!team || team.members.length !== members.length) {
    die(`team.created with ${team?.members?.length} members, expected ${members.length}`);
  }

  for (const w of workers) {
    const member = team.members.find((m) => m.name === w.name);
    if (!member) die(`created team is missing worker member ${w.name}`);
    if (member.role !== 'worker') die(`member ${w.name} has role ${member.role}, expected worker`);
    if ((member.ownedPaths ?? '') !== (w.ownedPaths ?? '')) {
      die(`ownedPaths mismatch for ${w.name}: member=${JSON.stringify(member.ownedPaths)} plan=${JSON.stringify(w.ownedPaths)}`);
    }
  }
  log('PASS', 'COMP-02: every created member carries the plan-composed ownedPaths ✓');

  /** SECONDARY (deferred): driving the build gate to satisfied and asserting the
   * released reviewer receives a scoped `git diff -- <ownedPaths>` per front is a
   * documented follow-on. It needs reviewer-pane text capture, which this harness
   * (like coord-e2e) doesn't have; building it would be heavy new machinery. The
   * keystone above already proves the composition -> member.ownedPaths thread, and
   * `buildReviewerMessage` consuming member.ownedPaths is covered by etapa-4b logic
   * + gates.test.ts. */

  console.log('\n[compose-e2e] ✅ ALL PASS — deterministic composition -> team members carry ownedPaths (COMP-02)');
  teardown();
  process.exit(0);
}

process.on('SIGINT', () => {
  teardown();
  process.exit(1);
});
main().catch((e) => die(e.message));
