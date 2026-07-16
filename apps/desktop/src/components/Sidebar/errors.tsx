import type { ReactNode } from 'react';

/** Daemon error codes with a translated, richly formatted rendering below —
 * every other code falls back to `lastError`'s raw English text as-is.
 * Exported: `TeamWizard` renders its own inline copy of the same errors for
 * the `team.create` round trip, keyed off this exact map so the wizard and
 * this banner can never translate the same code differently. Includes the
 * `TeamError` codes (see the daemon's team-manager.ts) plus the server's
 * pty-backend gate — all surfaced by `team.create` — and one
 * client-generated code (`daemon_disconnected`, not a daemon code): App
 * flushes in-flight `team.create` resolvers with it when the WebSocket
 * drops mid-create. */
export const ERROR_TRANSLATION_KEYS: Record<string, string> = {
  branch_checked_out_here: 'workspace.error.branchCheckedOutHere',
  branch_checked_out_elsewhere: 'workspace.error.branchCheckedOutElsewhere',
  base_branch_not_found: 'workspace.error.baseBranchNotFound',
  drop_file_too_large: 'pane.dropFile.tooLarge',
  teams_require_tmux: 'teams.new.requiresTmux',
  invalid_team_name: 'teams.error.invalidTeamName',
  no_members: 'teams.error.noMembers',
  exactly_one_lead: 'teams.error.exactlyOneLead',
  invalid_member_name: 'teams.error.invalidMemberName',
  team_setup_failed: 'teams.error.setupFailed',
  member_spawn_failed: 'teams.error.memberSpawnFailed',
  suggest_unavailable: 'teams.error.suggestUnavailable',
  suggest_failed: 'teams.error.suggestFailed',
  daemon_disconnected: 'teams.error.daemonDisconnected',
};

/** Last-resort tidy-up for a daemon error with no dedicated translated
 * message (`code` not in `ERROR_TRANSLATION_KEYS`). Node's `execFile` wraps
 * shell-outs as `Command failed: <full command>\n<stderr>` — the command
 * (absolute binary paths, internal flags) is noise, so surface just the
 * stderr, or from the first `fatal:`/`error:` marker; falls back to the
 * original text when it's not that shape. Exported for `TeamWizard`'s
 * inline error banner (same fallback, same round-trip contract). */
export function cleanDaemonError(message: string): string {
  const afterNewline = message.match(/\n([\s\S]+)$/);
  if (message.startsWith('Command failed:') && afterNewline) return afterNewline[1].trim();
  const marker = message.match(/\b(?:fatal|error):\s.+/i);
  if (marker) return marker[0].trim();
  return message.trim();
}

/** Splits a `{{placeholder}}` template into text/bold-value nodes instead of
 * flattening it into one plain string — `vars`' values (a branch name, a
 * path, ...) are the part worth calling out at a glance, so they're the part
 * that gets emphasized; the surrounding sentence stays regular weight. Takes
 * the *raw* template (call `t(key)` with no `vars`, per `I18nProvider`, to
 * get it un-interpolated) so this — not `t` — controls the interpolation. */
export function renderRichMessage(
  template: string,
  vars: Record<string, string> | undefined,
): ReactNode {
  if (!vars) return template;
  const parts: React.ReactNode[] = [];
  const re = /\{\{(\w+)\}\}/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(template)) !== null) {
    if (match.index > lastIndex) parts.push(template.slice(lastIndex, match.index));
    const value = vars[match[1]] ?? match[0];
    parts.push(
      <strong key={match.index} className="font-semibold">
        {value}
      </strong>,
    );
    lastIndex = re.lastIndex;
  }
  parts.push(template.slice(lastIndex));
  return parts;
}
