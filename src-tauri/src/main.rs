#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--mcp") {
        cadence_lib::run_mcp_stdio(&args);
        return;
    }
    cadence_lib::run()
}
