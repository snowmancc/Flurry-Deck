// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Started by an agent to pass word of itself to the Flurry that runs it: that is all it does.
    if flurry_lib::run_as_hook() {
        return;
    }
    flurry_lib::run()
}
