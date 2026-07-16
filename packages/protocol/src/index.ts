/**
 * Contract between the UI (Tauri/React) and the `agent-host` daemon.
 * Every message travels as JSON over a local WebSocket (127.0.0.1 + token).
 *
 * This is the package's single entry point (`@moide/protocol`) — a barrel over
 * the modules the contract is split across:
 *   - constants.ts      protocol/app-identity constants
 *   - entities.ts       domain schemas (SessionInfo, WorkspaceInfo, settings…)
 *   - messages/client.ts, messages/server.ts   the two discriminated unions
 *   - parse.ts          the safeParse boundary
 * Consumers import from `@moide/protocol`, never the individual files, so this
 * internal layout can change without touching call sites.
 */
export * from './constants.js';
export * from './entities.js';
export * from './messages/client.js';
export * from './messages/server.js';
export * from './parse.js';
export * from './role-templates.js';
