//! Ejecuta pitch-replay (instalado aparte, en Python) para sacar el tracking de un video:
//! localiza la instalación, abre la ventana de calibración, corre la extracción enviando
//! cada línea de su salida a la ventana, permite cancelar y lee los archivos resultantes.

use serde::Serialize;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::ipc::{Channel, Response};
use tauri::{AppHandle, Manager, Runtime, State};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

/// Sin ventana de consola para los procesos hijos (la de calibración es de pygame y sí se ve).
fn quiet(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    cmd
}

const EXE: &str = if cfg!(windows) { "pitch-replay.exe" } else { "pitch-replay" };
const PY: &str = if cfg!(windows) { "python.exe" } else { "python" };
const BIN: &str = if cfg!(windows) { "Scripts" } else { "bin" };

/// Proceso de pitch-replay en marcha: solo uno a la vez.
#[derive(Default)]
pub struct Running(Mutex<Option<Job>>);

struct Job {
    pid: u32,
    cancelled: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Install {
    found: bool,
    exe: Option<String>,
    /// None: no se pudo comprobar (no hay python.exe junto al programa).
    extract_ok: Option<bool>,
    missing: Vec<String>,
    gpu: Option<String>,
    problem: Option<String>,
}

/// Rutas donde suele quedar pitch-replay: la carpeta elegida, el PATH y clones habituales.
fn candidates(choice: Option<&str>) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let in_dir = |out: &mut Vec<PathBuf>, d: PathBuf| {
        out.push(d.join(".venv").join(BIN).join(EXE));
        out.push(d.join(BIN).join(EXE));
        out.push(d.join(EXE));
    };
    if let Some(c) = choice.filter(|c| !c.is_empty()) {
        let p = PathBuf::from(c);
        if p.is_file() { out.push(p) } else { in_dir(&mut out, p) }
        return out; // si la usuaria eligió una carpeta, no se busca en otro sitio
    }
    if let Some(paths) = std::env::var_os("PATH") {
        out.extend(std::env::split_paths(&paths).map(|d| d.join(EXE)));
    }
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        let h = PathBuf::from(home);
        for sub in [
            "pitch-replay",
            "Documents/GitHub/pitch-replay",
            "Documents/pitch-replay",
            "GitHub/pitch-replay",
            "source/repos/pitch-replay",
            "Desktop/pitch-replay",
            "Claude Code/pitch-replay",
        ] {
            in_dir(&mut out, h.join(sub));
        }
    }
    if let Some(la) = std::env::var_os("LOCALAPPDATA") {
        in_dir(&mut out, PathBuf::from(la).join("TROPSIQ").join("pitch-replay"));
    }
    out
}

/// Corre un proceso corto y devuelve su salida, o None si tarda más de `limit`.
fn output_within(mut cmd: Command, limit: Duration) -> Option<String> {
    let mut child = quiet(&mut cmd).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = stdout.read_to_string(&mut s);
        s
    });
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if start.elapsed() < limit => std::thread::sleep(Duration::from_millis(100)),
            _ => {
                let _ = child.kill();
                return None;
            }
        }
    }
    reader.join().ok()
}

const CHECK: &str = r#"
import importlib.util as u
missing = [m for m in ("torch", "rfdetr", "cv2", "sklearn", "scipy", "supervision", "pygame") if u.find_spec(m) is None]
print("MISSING " + " ".join(missing))
if not missing:
    import torch
    print("GPU " + (torch.cuda.get_device_name(0) if torch.cuda.is_available() else ""))
"#;

/// Busca pitch-replay y comprueba que tenga instaladas las librerías de extracción.
#[tauri::command]
pub async fn pr_locate(choice: Option<String>) -> Install {
    let Some(exe) = candidates(choice.as_deref()).into_iter().find(|p| p.is_file()) else {
        return Install {
            found: false,
            exe: None,
            extract_ok: None,
            missing: vec![],
            gpu: None,
            problem: Some(if choice.is_some_and(|c| !c.is_empty()) {
                "No encontré pitch-replay en esa carpeta.".into()
            } else {
                "No encontré pitch-replay en este equipo.".into()
            }),
        };
    };
    let mut info = Install {
        found: true,
        exe: Some(exe.to_string_lossy().into_owned()),
        extract_ok: None,
        missing: vec![],
        gpu: None,
        problem: None,
    };
    let python = exe.with_file_name(PY);
    if !python.is_file() {
        return info;
    }
    let mut cmd = Command::new(&python);
    cmd.args(["-c", CHECK]).env("PYTHONIOENCODING", "utf-8");
    match output_within(cmd, Duration::from_secs(90)) {
        None => info.problem = Some("Python de pitch-replay no respondió.".into()),
        Some(out) => {
            for line in out.lines() {
                if let Some(m) = line.strip_prefix("MISSING") {
                    info.missing = m.split_whitespace().map(String::from).collect();
                } else if let Some(g) = line.strip_prefix("GPU") {
                    let g = g.trim();
                    info.gpu = (!g.is_empty()).then(|| g.to_string());
                }
            }
            info.extract_ok = Some(info.missing.is_empty() && out.contains("MISSING"));
        }
    }
    info
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Paths {
    video_name: String,
    calibration: String,
    calibration_exists: bool,
    output: String,
    output_exists: bool,
}

/// Dónde van la calibración y el tracking de un video: junto a él, con su mismo nombre.
#[tauri::command]
pub fn pr_paths(video: String) -> Result<Paths, String> {
    let v = Path::new(&video);
    if !v.is_file() {
        return Err("No encuentro ese video".into());
    }
    let stem = v.file_stem().and_then(|s| s.to_str()).unwrap_or("video");
    let dir = v.parent().unwrap_or(Path::new("."));
    let cal = dir.join(format!("{stem}_calibracion.json"));
    let out = dir.join(format!("{stem}_tracking"));
    Ok(Paths {
        video_name: v.file_name().and_then(|s| s.to_str()).unwrap_or("").into(),
        calibration_exists: cal.is_file(),
        calibration: cal.to_string_lossy().into_owned(),
        output_exists: out.join("match.json").is_file() && out.join("frames.parquet").is_file(),
        output: out.to_string_lossy().into_owned(),
    })
}

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RunEvent {
    Line { stream: &'static str, text: String },
    Exit { code: Option<i32>, cancelled: bool },
}

/// Reenvía la salida línea a línea; también corta en \r (barras de progreso de descargas).
fn pump<R: Read>(mut r: R, stream: &'static str, ch: Channel<RunEvent>) {
    let mut line = Vec::new();
    let mut buf = [0u8; 4096];
    let send = |line: &mut Vec<u8>| {
        if !line.is_empty() {
            let text = String::from_utf8_lossy(line).trim_end().to_string();
            let _ = ch.send(RunEvent::Line { stream, text });
            line.clear();
        }
    };
    loop {
        let n = match r.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        for &b in &buf[..n] {
            if b == b'\n' || b == b'\r' { send(&mut line) } else { line.push(b) }
        }
    }
    send(&mut line);
}

/// Lanza `pitch-replay <args>` y avisa por el canal de cada línea y del final.
#[tauri::command]
pub fn pr_run<R: Runtime>(
    app: AppHandle<R>,
    running: State<'_, Running>,
    exe: String,
    args: Vec<String>,
    on_event: Channel<RunEvent>,
) -> Result<(), String> {
    let path = PathBuf::from(&exe);
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("").to_ascii_lowercase();
    if !name.starts_with("pitch-replay") || !path.is_file() {
        return Err("Eso no es el programa pitch-replay".into());
    }
    if !matches!(args.first().map(String::as_str), Some("calibrate") | Some("extract")) {
        return Err("Orden de pitch-replay no permitida".into());
    }
    let mut slot = running.0.lock().map_err(|e| e.to_string())?;
    if slot.is_some() {
        return Err("Ya hay una extracción en marcha".into());
    }
    // Carpeta de trabajo fija: ahí quedan los modelos que descarga la primera vez
    let work = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("pitch-replay");
    std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;
    let mut cmd = Command::new(&path);
    cmd.args(&args)
        .current_dir(&work)
        .env("PYTHONUNBUFFERED", "1")
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYGAME_HIDE_SUPPORT_PROMPT", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child: Child = quiet(&mut cmd)
        .spawn()
        .map_err(|e| format!("No se pudo iniciar pitch-replay: {e}"))?;
    *slot = Some(Job { pid: child.id(), cancelled: false });
    drop(slot);

    let out = child.stdout.take().map(|s| {
        let ch = on_event.clone();
        std::thread::spawn(move || pump(s, "out", ch))
    });
    let err = child.stderr.take().map(|s| {
        let ch = on_event.clone();
        std::thread::spawn(move || pump(s, "err", ch))
    });
    std::thread::spawn(move || {
        let status = child.wait();
        for t in [out, err].into_iter().flatten() {
            let _ = t.join();
        }
        let state = app.state::<Running>();
        let cancelled = state
            .0
            .lock()
            .ok()
            .and_then(|mut s| s.take())
            .is_some_and(|j| j.cancelled);
        let code = status.ok().and_then(|s| s.code());
        let _ = on_event.send(RunEvent::Exit { code, cancelled });
    });
    Ok(())
}

/// Termina el proceso y sus hijos (el lanzador de Python abre otro proceso).
fn kill_tree(pid: u32) {
    #[cfg(windows)]
    let _ = quiet(&mut Command::new("taskkill"))
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    #[cfg(not(windows))]
    let _ = Command::new("kill").arg(pid.to_string()).status();
}

#[tauri::command]
pub fn pr_cancel(running: State<'_, Running>) {
    let pid = running.0.lock().ok().and_then(|mut s| {
        s.as_mut().map(|j| {
            j.cancelled = true;
            j.pid
        })
    });
    if let Some(pid) = pid {
        kill_tree(pid);
    }
}

/// Al cerrar TROPSIQ no se deja una extracción corriendo sin ventana.
pub fn stop_on_exit<R: Runtime>(app: &AppHandle<R>) {
    if let Some(job) = app.state::<Running>().0.lock().ok().and_then(|mut s| s.take()) {
        kill_tree(job.pid);
    }
}

/// Lee uno de los archivos de tracking que produjo pitch-replay (sin pasar por JSON).
#[tauri::command]
pub fn read_tracking_file(path: String) -> Result<Response, String> {
    let p = Path::new(&path);
    let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("").to_ascii_lowercase();
    if !matches!(name.as_str(), "match.json" | "frames.parquet" | "view.parquet") {
        return Err("Solo se leen match.json, frames.parquet y view.parquet".into());
    }
    std::fs::read(p).map(Response::new).map_err(|e| e.to_string())
}
