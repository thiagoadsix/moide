/** Ids of sessions the user intentionally killed — via the sidebar row's X
 * or the pane header's "Kill session". The Terminal consults this when a
 * `session.exit` arrives to show a clean "session ended" instead of the
 * process's raw exit code, which for a deliberate kill is just noise and
 * isn't even consistent (a SIGHUP'd Claude Code reports 129, a shell 1, …).
 * A module-level set rather than prop-drilling: the two kill triggers and
 * the Terminal that reacts to the exit live in different branches of the
 * tree, and this is ephemeral, per-run signalling — nothing to persist. */
export const intentionallyKilledSessions = new Set<string>();
