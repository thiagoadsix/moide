use serde_json::Value;
use std::fs;

// Generated at build time from `app.config.json` (monorepo root) by
// `build.rs` — see that file for why Rust can't just import the TS
// constant. Exposes `APP_DIR_NAME` and `APP_DISPLAY_NAME`.
include!(concat!(env!("OUT_DIR"), "/app_config.rs"));

/// Returns the contents of daemon.json (port, token, pid...) so the
/// frontend can discover where agent-host is listening. The file is
/// already camelCase (written by Node), so we pass it through as raw JSON.
#[tauri::command]
fn daemon_info() -> Result<Value, String> {
    // `MOIDE_DIR_NAME` isolates a git-worktree dev instance into its own
    // config dir. Read at runtime (not compile time) so the same binary works
    // for any worktree; must match packages/agent-host/src/config.ts, which
    // reads the same var when writing daemon.json. Empty -> the base app name.
    let dir_name = std::env::var("MOIDE_DIR_NAME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| APP_DIR_NAME.to_string());
    let path = dirs::config_dir()
        .ok_or_else(|| "OS config directory not found".to_string())?
        .join(&dir_name)
        .join("daemon.json");

    let raw = fs::read_to_string(&path)
        .map_err(|e| format!("daemon hasn't published {} yet: {e}", path.display()))?;

    serde_json::from_str::<Value>(&raw).map_err(|e| format!("invalid daemon.json: {e}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![daemon_info])
        .run(tauri::generate_context!())
        .unwrap_or_else(|e| panic!("failed to start {APP_DISPLAY_NAME}: {e}"));
}
