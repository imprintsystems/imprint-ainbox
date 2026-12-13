fn main() {
    // The app's own commands, each a permission: the bundled setup page gets them all
    // (capabilities/setup.json), the inbox's pages only the settings (main.rs, allow_inbox).
    let commands = &[
        "setup_state",
        "use_server",
        "run_here",
        "back_to_inbox",
        "app_settings",
        "app_change_setup",
        "app_set_test_mode",
        "app_set_start_at_login",
        "app_check_updates",
    ];
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(commands))).expect("tauri build");
}
