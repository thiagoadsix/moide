use std::env;
use std::fs;
use std::path::Path;

/// Generates `OUT_DIR/app_config.rs` from `app.config.json` (monorepo
/// root) — the same file `scripts/generate-app-config.mjs` reads for the TS
/// side. Rust can't import TS, so this is the one genuine copy: derived at
/// build time, never hand-edited.
fn generate_app_config() {
    let manifest_dir = env::var("CARGO_MANIFEST_DIR").unwrap();
    let config_path = Path::new(&manifest_dir).join("../../../app.config.json");
    println!("cargo:rerun-if-changed={}", config_path.display());

    let raw = fs::read_to_string(&config_path)
        .unwrap_or_else(|e| panic!("failed to read {}: {e}", config_path.display()));
    let json: serde_json::Value =
        serde_json::from_str(&raw).unwrap_or_else(|e| panic!("invalid app.config.json: {e}"));

    let field = |key: &str| -> String {
        json.get(key)
            .and_then(|v| v.as_str())
            .unwrap_or_else(|| panic!("app.config.json: missing field \"{key}\""))
            .to_string()
    };

    let out_dir = env::var("OUT_DIR").unwrap();
    let dest = Path::new(&out_dir).join("app_config.rs");
    let generated = format!(
        "pub const APP_DIR_NAME: &str = {:?};\npub const APP_DISPLAY_NAME: &str = {:?};\n",
        field("dirName"),
        field("displayName"),
    );
    fs::write(dest, generated).expect("failed to write generated app_config.rs");
}

fn main() {
    generate_app_config();
    tauri_build::build()
}
