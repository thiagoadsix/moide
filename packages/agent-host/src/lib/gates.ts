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

// --- marker builders (return bare filenames, not paths) ---

export function buildMarker(memberName: string): string {
  return `build-${slugMember(memberName)}.done`;
}

export function reviewMarker(): string {
  return 'review.done';
}

export function rejectMarker(memberName: string): string {
  return `reject-${slugMember(memberName)}`;
}

export function planMarker(): string {
  return 'plan.done';
}

/**
 * Total + reversible parse of a marker filename to the gate action it
 * represents. Unknown/garbage → `null` (never throws).
 *
 * Result shape (T6/GateManager acts on this):
 *   { kind: GateKind; member?: string; reject?: boolean }
 * - `build-<slug>.done` → { kind: 'build', member: <slug> }
 * - `review.done`       → { kind: 'review' }
 * - `reject-<slug>`     → { kind: 'build', member: <slug>, reject: true }
 * - `plan.done`         → { kind: 'plan' }
 *
 * NOTE: reject maps to the BUILD gate (it reopens that member's build slot),
 * distinguished from a build-done by the `reject: true` flag — NOT a separate
 * kind. `member` is a slug; join back to a human name via your own map.
 */
export function parseMarker(
  filename: string,
): { kind: GateKind; member?: string; reject?: boolean } | null {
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

  return null;
}
