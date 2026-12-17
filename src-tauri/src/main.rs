// Sin consola negra detrás de la ventana en la versión instalada.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::Path;

mod pitch;

use tauri::Manager;

fn extension(path: &str) -> Option<String> {
    Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
}

/// Guarda un proyecto (.json), una tabla (.csv) o un XML de Sportscode (.xml) en la ruta
/// que la usuaria eligió en el diálogo "Guardar como".
#[tauri::command]
fn save_text(path: String, contents: String) -> Result<(), String> {
    match extension(&path).as_deref() {
        Some("json") | Some("csv") | Some("xml") => std::fs::write(&path, contents).map_err(|e| e.to_string()),
        _ => Err("Solo se pueden guardar archivos .json, .csv o .xml".into()),
    }
}

/// Decodifica una ruta enviada con encodeURIComponent (las cabeceras solo admiten ASCII).
fn percent_decode(s: &str) -> Result<String, String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            let hex = std::str::from_utf8(&b[i + 1..i + 3]).map_err(|e| e.to_string())?;
            out.push(u8::from_str_radix(hex, 16).map_err(|_| "Ruta mal codificada".to_string())?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "Ruta mal codificada".into())
}

/// Guarda un video exportado (.mp4 o .webm). El contenido llega como cuerpo binario
/// (sin pasar por JSON) y la ruta, codificada, en la cabecera "x-path".
#[tauri::command]
fn save_bytes(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let raw = request
        .headers()
        .get("x-path")
        .and_then(|v| v.to_str().ok())
        .ok_or("Falta la ruta del archivo")?;
    let path = percent_decode(raw)?;
    match extension(&path).as_deref() {
        Some("mp4") | Some("webm") => {}
        _ => return Err("Solo se pueden guardar videos .mp4 o .webm".into()),
    }
    match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => std::fs::write(&path, bytes).map_err(|e| e.to_string()),
        _ => Err("El video no llegó como datos binarios".into()),
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(pitch::Running::default())
        .invoke_handler(tauri::generate_handler![
            save_text,
            save_bytes,
            pitch::pr_locate,
            pitch::pr_paths,
            pitch::pr_run,
            pitch::pr_cancel,
            pitch::read_tracking_file
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                pitch::stop_on_exit(window.app_handle());
            }
        })
        .run(tauri::generate_context!())
        .expect("no se pudo iniciar TROPSIQ");
}
