fn main() {
    // tauri_build watches the configuration files, not the icons they name. Without these, a new icon isn't
    // compiled into the exe and the window until something else makes cargo build again.
    println!("cargo:rerun-if-changed=icons");
    println!("cargo:rerun-if-changed=icons-dev");
    tauri_build::build()
}
