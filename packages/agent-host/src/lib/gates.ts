import fs from 'node:fs';
import path from 'node:path';
import { slugBranch, type GateKind } from '@moide/protocol';

/**
 * Marker-file gate substrate. The presence of a file under
 * `<worktree>/.moide/gates/` IS the truth for a gate — provider-agnostic
 * (works on pty and tmux alike), no tmux primitives involved. Members are
 * keyed by their SLUG (see `slugMember`) so builders and `parseMarker`
 * round-trip; a caller that wants the human name must keep its own map.
 *
 * Files:
 *   build-<slug>.done — member's front built + typecheck green
 *   review.done       — reviewer approves (honored only if no reject-* present)
 *   reject-<slug>     — bounce that member's build back (reopens the build gate)
 *   plan.done         — lead releases workers
 */

/** Same slug rule the repo uses for branch/folder names (`slugBranch`), so a
 * gate member key stays filesystem-safe AND consistent with the rest of the
 * app. Gate member-state keys are therefore slugs — a lossy name (e.g. one
 * with spaces) is stored/looked up by its slug. */
export function slugMember(memberName: string): string {
  return slugBranch(memberName);
}

export function gatesDir(worktreePath: string): string {
  return path.join(worktreePath, '.moide', 'gates');
}

export function ensureGatesDir(worktreePath: string): void {
  fs.mkdirSync(gatesDir(worktreePath), { recursive: true });
}

export function gateBinDir(worktreePath: string): string {
  return path.join(worktreePath, '.moide', 'bin');
}

/**
 * The provider-blind `.moide/bin/gate` helper: a POSIX-sh wrapper agents run
 * (`gate done|approve|reject <slug>|plan`) so they never hand-type a marker
 * path. It resolves the member slug + gates dir from the `MOIDE_MEMBER_SLUG` /
 * `MOIDE_GATES_DIR` the daemon injects at launch (raw `echo` is the fallback the
 * templates still show). Single-quoted lines keep shell `$vars` out of the JS
 * template-literal interpolation.
 */
const GATE_HELPER = [
  '#!/bin/sh',
  'set -e',
  'dir="${MOIDE_GATES_DIR:-.moide/gates}"',
  'slug="${MOIDE_MEMBER_SLUG:-}"',
  'mkdir -p "$dir"',
  'case "$1" in',
  '  done)',
  '    [ -n "$slug" ] || { echo "gate: MOIDE_MEMBER_SLUG não definido" >&2; exit 1; }',
  '    : > "$dir/build-$slug.done" ;;',
  '  approve) : > "$dir/review.done" ;;',
  '  reject)',
  '    [ -n "$2" ] || { echo "gate: uso: gate reject <slug-do-worker>" >&2; exit 1; }',
  '    : > "$dir/reject-$2" ;;',
  '  plan) : > "$dir/plan.done" ;;',
  '  *) echo "gate: uso: gate done|approve|reject <slug>|plan" >&2; exit 1 ;;',
  'esac',
  '',
].join('\n');

export function ensureGateHelper(worktreePath: string): void {
  const dir = gateBinDir(worktreePath);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'gate'), GATE_HELPER, { mode: 0o755 });
}

export function buildMarker(memberName: string): string {
  return `build-${slugMember(memberName)}.done`;
}

export function reviewMarker(): string {
  return 'review.done';
}

export function rejectMarker(memberName: string): string {
  return `reject-${slugMember(memberName)}`;
}

export function failedMarker(memberName: string): string {
  return `failed-${slugMember(memberName)}`;
}

export function planMarker(): string {
  return 'plan.done';
}

/**
 * Total + reversible parse of a marker filename to the gate action it
 * represents. Unknown/garbage → `null` (never throws).
 *
 * Result shape (GateManager acts on this):
 *   { kind: GateKind; member?: string; reject?: boolean; failed?: boolean }
 * - `build-<slug>.done` → { kind: 'build', member: <slug> }
 * - `review.done`       → { kind: 'review' }
 * - `reject-<slug>`     → { kind: 'build', member: <slug>, reject: true }
 * - `failed-<slug>`     → { kind: 'build', member: <slug>, failed: true }
 * - `plan.done`         → { kind: 'plan' }
 *
 * NOTE: reject and failed both map to the BUILD gate (a member's build slot),
 * distinguished from a build-done and from each other by the `reject`/`failed`
 * flag — NOT separate kinds. `member` is a slug; join back to a human name via
 * your own map.
 */
export function parseMarker(
  filename: string,
): { kind: GateKind; member?: string; reject?: boolean; failed?: boolean } | null {
  if (filename === reviewMarker()) return { kind: 'review' };
  if (filename === planMarker()) return { kind: 'plan' };

  if (filename.startsWith('build-') && filename.endsWith('.done')) {
    const member = filename.slice('build-'.length, filename.length - '.done'.length);
    if (member.length > 0) return { kind: 'build', member };
    return null;
  }

  if (filename.startsWith('reject-')) {
    const member = filename.slice('reject-'.length);
    if (member.length > 0) return { kind: 'build', member, reject: true };
    return null;
  }

  if (filename.startsWith('failed-')) {
    const member = filename.slice('failed-'.length);
    if (member.length > 0) return { kind: 'build', member, failed: true };
    return null;
  }

  return null;
}
