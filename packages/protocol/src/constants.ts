import { APP_DIR_NAME, APP_DISPLAY_NAME, APP_BUNDLE_IDENTIFIER } from './app-config.generated.js';

/**
 * Shared protocol constants and the app-identity values generated from
 * `app.config.json` (root) via `app-config.generated.ts` (produced by
 * scripts/generate-app-config.mjs). The Rust side (apps/desktop/src-tauri)
 * generates its own mirror from the same `app.config.json` in `build.rs` —
 * Rust can't import TS, so that's the one genuine duplication, and it's
 * generated, not hand-edited.
 */
export const PROTOCOL_VERSION = 1;
export { APP_DIR_NAME, APP_DISPLAY_NAME, APP_BUNDLE_IDENTIFIER };
export const DAEMON_INFO_FILE = 'daemon.json';
