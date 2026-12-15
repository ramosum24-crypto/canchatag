// Sin consola negra detrás de la ventana en la versión instalada.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::Path;

/// Guarda un proyecto (.json) o una tabla (.csv) en la ruta que la usuaria eligió
/// en el diálogo "Guardar como".
#[tauri::command]
fn save_text(path: String, contents: String) -> Result<(), String> {
    let ext = Path::new(&path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase());
    match ext.as_deref() {
        Some("json") | Some("csv") => std::fs::write(&path, contents).map_err(|e| e.to_string()),
        _ => Err("Solo se pueden guardar archivos .json o .csv".into()),
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![save_text])
        .run(tauri::generate_context!())
        .expect("no se pudo iniciar CanchaTag");
}
