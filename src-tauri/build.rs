fn main() {
    #[cfg(target_os = "macos")]
    compile_macos_dock_bridge();

    tauri_build::build()
}

#[cfg(target_os = "macos")]
fn compile_macos_dock_bridge() {
    use std::env;
    use std::path::PathBuf;
    use std::process::Command;

    println!("cargo:rerun-if-changed=macos/dock_menu.m");
    println!("cargo:rerun-if-changed=macos/spellcheck.m");

    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR missing"));
    let dock_obj_path = out_dir.join("cadence_dock_menu.o");
    let spell_obj_path = out_dir.join("cadence_spellcheck.o");
    let lib_path = out_dir.join("libcadence_dock_menu.a");

    let target_arch = env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_else(|_| "aarch64".to_string());
    let clang_arch = match target_arch.as_str() {
        "aarch64" => "arm64",
        "x86_64" => "x86_64",
        other => other,
    };

    for (src, obj) in [
        ("macos/dock_menu.m", &dock_obj_path),
        ("macos/spellcheck.m", &spell_obj_path),
    ] {
        let status = Command::new("clang")
            .args([
                "-c",
                "-fobjc-arc",
                "-arch",
                clang_arch,
                "-mmacosx-version-min=11.0",
                "-O2",
                src,
                "-o",
            ])
            .arg(obj)
            .status()
            .unwrap_or_else(|_| panic!("Failed to invoke clang to compile {src}"));
        assert!(
            status.success(),
            "clang failed compiling {src} with status: {status}"
        );
    }

    let ar_status = Command::new("ar")
        .args(["rcs"])
        .arg(&lib_path)
        .arg(&dock_obj_path)
        .arg(&spell_obj_path)
        .status()
        .expect("Failed to invoke ar to archive libcadence_dock_menu.a");
    assert!(
        ar_status.success(),
        "ar failed creating libcadence_dock_menu.a with status: {ar_status}"
    );

    println!("cargo:rustc-link-search=native={}", out_dir.display());
    println!("cargo:rustc-link-lib=static=cadence_dock_menu");
    println!("cargo:rustc-link-lib=framework=Cocoa");
    println!("cargo:rustc-link-lib=framework=Carbon");
}
