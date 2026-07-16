use serde_json::Value;
use std::fs;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::path::BaseDirectory;
use tauri::{Manager, RunEvent};

// Generated at build time from `app.config.json` (monorepo root) by
// `build.rs` — see that file for why Rust can't just import the TS
// constant. Exposes `APP_DIR_NAME` and `APP_DISPLAY_NAME`.
include!(concat!(env!("OUT_DIR"), "/app_config.rs"));

/// Holds the bundled Node daemon child so we can kill it when the app exits.
/// In `tauri dev` the daemon is started by `beforeDevCommand` instead, so this
/// stays `None`; only release builds spawn the sidecar (see `spawn_daemon`).
struct DaemonChild(Mutex<Option<Child>>);

/// Returns the contents of daemon.json (port, token, pid...) so the
/// frontend can discover where agent-host is listening. The file is
/// already camelCase (written by Node), so we pass it through as raw JSON.
#[tauri::command]
fn daemon_info() -> Result<Value, String> {
    // Precedence must match packages/agent-host/src/lib/config.ts, which reads
    // the same vars when writing daemon.json: `MOIDE_DIR_NAME` (a git-worktree
    // dev instance's own config dir — an explicit name always wins) >
    // `MOIDE_DEV` flag (`<app>-dev`, set by the dev npm scripts as a FLAG so
    // they never clobber an instance's explicit name) > the base app name.
    // Read at runtime (not compile time) so the same binary works anywhere.
    let dir_name = std::env::var("MOIDE_DIR_NAME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            if std::env::var("MOIDE_DEV").ok().filter(|s| !s.trim().is_empty()).is_some() {
                format!("{APP_DIR_NAME}-dev")
            } else {
                APP_DIR_NAME.to_string()
            }
        });
    let path = dirs::config_dir()
        .ok_or_else(|| "OS config directory not found".to_string())?
        .join(&dir_name)
        .join("daemon.json");

    let raw = fs::read_to_string(&path)
        .map_err(|e| format!("daemon hasn't published {} yet: {e}", path.display()))?;

    serde_json::from_str::<Value>(&raw).map_err(|e| format!("invalid daemon.json: {e}"))
}

/// Native macOS file picker with hidden files visible — the dialog plugin's
/// panel (rfd) has no `showsHiddenFiles` switch, so dotfolders (`.claude/`,
/// `.specs/`, `.moide/`…) — exactly where agent context lives — are
/// unreachable through it. Returns `None` when the user cancels. macOS only;
/// other platforms get the JS-side fallback to the plugin picker.
#[cfg(target_os = "macos")]
#[tauri::command]
fn pick_files_showing_hidden(
    app: tauri::AppHandle,
    default_path: Option<String>,
    multiple: bool,
) -> Result<Option<Vec<String>>, String> {
    use std::sync::mpsc;

    // NSOpenPanel is main-thread-only; commands run off-main, so hop over and
    // block this worker on the reply channel until the modal resolves.
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        use objc2::MainThreadMarker;
        use objc2_app_kit::{NSModalResponseOK, NSOpenPanel};
        use objc2_foundation::{NSString, NSURL};

        let mtm = MainThreadMarker::new().expect("run_on_main_thread guarantees main thread");
        let panel = NSOpenPanel::openPanel(mtm);
        panel.setShowsHiddenFiles(true);
        panel.setCanChooseFiles(true);
        panel.setCanChooseDirectories(false);
        panel.setAllowsMultipleSelection(multiple);
        if let Some(dir) = default_path {
            panel.setDirectoryURL(Some(&NSURL::fileURLWithPath(&NSString::from_str(&dir))));
        }
        let picked = if panel.runModal() == NSModalResponseOK {
            let urls = panel.URLs();
            Some(
                urls.iter()
                    .filter_map(|url| url.path().map(|p| p.to_string()))
                    .collect::<Vec<String>>(),
            )
        } else {
            None
        };
        let _ = tx.send(picked);
    })
    .map_err(|e| e.to_string())?;
    rx.recv().map_err(|e| e.to_string())
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn pick_files_showing_hidden(
    _default_path: Option<String>,
    _multiple: bool,
) -> Result<Option<Vec<String>>, String> {
    Err("unsupported platform".into())
}

/// Launch the bundled `agent-host` daemon (`node sidecar/daemon.cjs`). The Node
/// runtime is shipped as a Tauri `externalBin`, so at runtime it sits next to
/// the app's main binary (`Contents/MacOS/node`); the daemon bundle + its
/// node-pty tree live under `Contents/Resources/sidecar/`. Release builds only
/// — in dev the daemon runs via `beforeDevCommand`. Best-effort: on any failure
/// the app still opens and the UI just stays in its "connecting…" retry loop.
fn spawn_daemon(app: &tauri::AppHandle) {
    let daemon = match app
        .path()
        .resolve("sidecar/daemon.cjs", BaseDirectory::Resource)
    {
        Ok(p) => p,
        Err(e) => {
            eprintln!("moIDE: cannot resolve bundled daemon.cjs: {e}");
            return;
        }
    };

    // Tauri's resource copy can drop the exec bit, but node-pty's spawn-helper
    // must stay executable or PTY creation fails. Re-assert +x, ignoring errors
    // (the file may already be correct, or the bundle read-only for this user).
    #[cfg(unix)]
    for arch in ["darwin-arm64", "darwin-x64"] {
        if let Ok(helper) = app.path().resolve(
            format!("sidecar/node_modules/@lydell/node-pty-{arch}/spawn-helper"),
            BaseDirectory::Resource,
        ) {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&helper, fs::Permissions::from_mode(0o755));
        }
    }

    // The `externalBin` Node runtime is copied next to the main executable with
    // its target-triple suffix stripped, i.e. `<MacOS>/node`.
    let node = match std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join("node")))
    {
        Some(n) => n,
        None => {
            eprintln!("moIDE: cannot locate bundled node runtime");
            return;
        }
    };

    // stdio -> null: nothing reads the daemon's output, and leaving a pipe
    // unread would eventually block its writes.
    match Command::new(&node)
        .arg(&daemon)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(child) => {
            app.state::<DaemonChild>().0.lock().unwrap().replace(child);
        }
        Err(e) => eprintln!("moIDE: failed to spawn daemon: {e}"),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(DaemonChild(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![daemon_info, pick_files_showing_hidden])
        .setup(|app| {
            // Dev runs the daemon via beforeDevCommand; only release bundles
            // ship and launch the sidecar themselves.
            if !cfg!(debug_assertions) {
                spawn_daemon(&app.handle().clone());
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .unwrap_or_else(|e| panic!("failed to start {APP_DISPLAY_NAME}: {e}"))
        .run(|app, event| {
            // Kill the daemon we spawned so it doesn't outlive the window.
            if let RunEvent::Exit = event {
                if let Some(mut child) = app.state::<DaemonChild>().0.lock().unwrap().take() {
                    let _ = child.kill();
                }
            }
        });
}
