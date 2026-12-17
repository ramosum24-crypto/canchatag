/* ============================================================
 * Extraer tracking del video con pitch-replay (solo en el programa de escritorio)
 *
 * pitch-replay se instala aparte (Python con detección por IA). Aquí se localiza,
 * se abre su ventana de calibración, se corre la extracción mostrando el progreso
 * y el resultado se abre ya sincronizado: pitch-replay guarda en match.json el
 * segundo del video en el que empieza el tracking (video_start_s).
 * ============================================================ */

const EXTRACT = {
  // Etapas que anuncia pitch-replay ("etapa: 0/n" al empezar, "etapa (12.3s): n/n" al acabar)
  stages: {
    'segments': ['Buscando cortes de cámara', 3],
    'detections': ['Detectando jugadoras y balón (la etapa más larga)', 55],
    'people tracks': ['Siguiendo a cada jugadora', 6],
    'pitch mapping': ['Ubicando la cancha en cada imagen', 12],
    'visible area': ['Calculando la zona visible', 3],
    'projection': ['Pasando las posiciones a metros', 3],
    'torso colours': ['Leyendo los colores de las camisetas', 6],
    'roles': ['Separando los dos equipos', 3],
    'stitching': ['Uniendo trayectorias', 3],
    'clean-up': ['Limpiando los datos', 2],
    'ball': ['Siguiendo el balón', 2],
    'assemble': ['Armando los archivos', 2],
  },
  logLines: 400,
};

const ex = {
  install: null,     // resultado de pr_locate
  video: '',         // ruta del video elegido
  paths: null,       // resultado de pr_paths
  running: null,     // { phase, t0, done:Set, current, lastErr, timer }
  checking: 0,
};

const exEl = (id) => $(`#${id}`);

function exLog(text, stream) {
  const pre = exEl('exLog');
  const line = document.createElement('span');
  if (stream === 'err') line.className = 'err';
  line.textContent = `${text}\n`;
  pre.appendChild(line);
  while (pre.childNodes.length > EXTRACT.logLines) pre.firstChild.remove();
  pre.scrollTop = pre.scrollHeight;
}

/** "1:30", "90" o "1:02:00" → segundos; vacío → null. */
function exParseTime(s) {
  s = String(s || '').trim();
  if (!s) return null;
  if (!/^\d+(:\d{1,2}){0,2}(\.\d+)?$/.test(s)) return NaN;
  return s.split(':').reduce((acc, p) => acc * 60 + Number(p), 0);
}

const exBaseName = (p) => String(p || '').split(/[\\/]/).pop();
const exDir = (p) => String(p || '').replace(/[\\/][^\\/]*$/, '');

/* ---------- Estado de los tres pasos ---------- */

function exRenderVideo() {
  const p = ex.paths;
  exEl('exVideo').textContent = ex.video ? exBaseName(ex.video) : 'Ningún video elegido';
  exEl('exVideo').title = ex.video;
  exEl('exVideo').classList.toggle('muted', !ex.video);
  const notes = [];
  if (p) {
    if (state.videoName && state.videoName !== p.videoName) {
      notes.push(`Ojo: el video abierto ahora es "${state.videoName}". Para ver el tracking sincronizado, abre después "${p.videoName}".`);
    }
    notes.push(`El resultado se guarda junto al video, en la carpeta "${exBaseName(p.output)}".`);
  }
  exEl('exVideoNote').textContent = notes.join(' ');
  const hasCal = !!p?.calibrationExists;
  exEl('exReuseRow').classList.toggle('hidden', !hasCal);
  if (!hasCal) exEl('exReuseCal').checked = false;
  exEl('exOpenExisting').classList.toggle('hidden', !p?.outputExists || !!ex.running);
}

function exRenderInstall() {
  const i = ex.install;
  const box = exEl('exInstall');
  const note = exEl('exInstallNote');
  exEl('exHowTo').classList.add('hidden');
  box.classList.remove('ok', 'bad', 'rtl');
  if (ex.checking) {
    box.textContent = 'Buscando pitch-replay y comprobando sus librerías…';
    note.textContent = 'La primera comprobación puede tardar unos segundos.';
    return;
  }
  if (!i?.found) {
    box.textContent = i?.problem || 'No encontré pitch-replay.';
    box.classList.add('bad');
    note.textContent = 'Elige la carpeta donde clonaste pitch-replay (la que tiene la carpeta .venv). La instalación con un clic llegará en una próxima versión.';
    exEl('exHowTo').classList.remove('hidden');
    return;
  }
  box.textContent = i.exe;
  box.classList.add('rtl');
  box.title = i.exe;
  if (i.extractOk === false) {
    box.classList.add('bad');
    note.textContent = `Está instalado, pero le faltan las librerías de extracción (${i.missing.join(', ')}).`;
    exEl('exHowTo').classList.remove('hidden');
  } else if (i.extractOk === true) {
    box.classList.add('ok');
    note.textContent = i.gpu
      ? `Listo. Usará la GPU ${i.gpu}.`
      : 'Listo, pero sin GPU compatible: la extracción irá mucho más lenta (puede tardar varias veces lo que dura el video).';
  } else {
    note.textContent = i.problem || 'Lo encontré, pero no pude comprobar sus librerías. Puedes intentarlo igual.';
  }
}

function exRenderButtons() {
  const run = !!ex.running;
  const ready = !!ex.video && ex.install?.found && ex.install.extractOk !== false && !ex.checking;
  exEl('exStart').disabled = run || !ready;
  exEl('exStart').textContent = exEl('exReuseCal').checked ? 'Extraer' : 'Calibrar y extraer';
  exEl('exStart').classList.toggle('hidden', run);
  exEl('exCancel').classList.toggle('hidden', !run);
  exEl('exClose').classList.toggle('hidden', run);
  for (const id of ['exPickVideo', 'exPickInstall', 'exFrom', 'exTo', 'exReuseCal']) exEl(id).disabled = run;
  exEl('exOpenExisting').classList.toggle('hidden', run || !ex.paths?.outputExists);
}

function exRenderAll() {
  exRenderVideo();
  exRenderInstall();
  exRenderButtons();
}

async function exLocate(choice) {
  ex.checking++;
  exRenderAll();
  try {
    ex.install = await TAURI.core.invoke('pr_locate', { choice: choice ?? settings.prChoice ?? null });
  } catch (err) {
    ex.install = { found: false, problem: String(err) };
  } finally {
    ex.checking--;
  }
  exRenderAll();
}

async function exSetVideo(path) {
  exEl('exError').textContent = '';
  try {
    ex.paths = await TAURI.core.invoke('pr_paths', { video: path });
    ex.video = path;
    settings.prLastVideo = path;
    saveSettings();
    exEl('exReuseCal').checked = ex.paths.calibrationExists;
  } catch (err) {
    ex.video = '';
    ex.paths = null;
    exEl('exError').textContent = String(err);
  }
  exRenderAll();
}

/* ---------- Abrir el panel ---------- */

async function openExtractDialog() {
  if (!TAURI) return;
  exEl('exError').textContent = '';
  if (!ex.running) {
    exEl('exProgress').classList.add('hidden');
    // Proponer el último video usado si es el que está abierto ahora
    const last = settings.prLastVideo;
    if (!ex.video && last && (!state.videoName || exBaseName(last) === state.videoName)) {
      await exSetVideo(last).catch(() => {});
      if (!ex.video) exEl('exError').textContent = '';
    }
  }
  exRenderAll();
  exEl('extractDialog').showModal();
  if (!ex.install && !ex.checking) exLocate();
}

async function exPickVideo() {
  const path = await TAURI.dialog.open({
    multiple: false,
    directory: false,
    defaultPath: ex.video ? exDir(ex.video) : (settings.prLastVideo ? exDir(settings.prLastVideo) : undefined),
    filters: [{ name: 'Video', extensions: ['mp4', 'mov', 'm4v', 'mkv', 'avi', 'webm', 'mts'] }],
  });
  if (path) await exSetVideo(path);
}

async function exPickInstall() {
  const dir = await TAURI.dialog.open({ directory: true, multiple: false, title: 'Carpeta de pitch-replay' });
  if (!dir) return;
  settings.prChoice = dir;
  saveSettings();
  await exLocate(dir);
}

/* ---------- Correr pitch-replay ---------- */

/** Ejecuta pitch-replay y resuelve con { code, cancelled } al terminar. */
function exRun(args) {
  return new Promise((resolve, reject) => {
    const ch = new TAURI.core.Channel();
    ch.onmessage = (m) => {
      if (m.kind === 'line') exOnLine(m.text, m.stream);
      else if (m.kind === 'exit') resolve(m);
    };
    exLog(`> pitch-replay ${args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`);
    TAURI.core.invoke('pr_run', { exe: ex.install.exe, args, onEvent: ch }).catch(reject);
  });
}

function exOnLine(text, stream) {
  exLog(text, stream);
  const r = ex.running;
  if (!r) return;
  if (stream === 'err' && text.trim()) r.lastErr = text.trim();
  // "detections: 0/1500" o "detections (812.402s): 1500/1500"
  const m = /^([a-z][a-z -]*?)(?: \(([\d.]+)s\))?: (\d+)\/(\d+)$/.exec(text.trim());
  if (m && EXTRACT.stages[m[1]]) {
    if (m[2] != null) r.done.add(m[1]);
    else r.current = m[1];
    exProgressUpdate();
  } else if (/^usable \d+\/\d+/.test(text.trim())) {
    r.summary = text.trim();
  }
}

function exElapsed(r) {
  const s = Math.round((Date.now() - r.t0) / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
}

function exProgressUpdate() {
  const r = ex.running;
  if (!r) return;
  const steps = exEl('exSteps').children;
  const order = ['cal', 'ext', 'load'];
  const idx = order.indexOf(r.phase);
  [...steps].forEach((li, i) => {
    li.classList.toggle('done', i < idx || (r.skipCal && i === 0));
    li.classList.toggle('now', i === idx);
  });
  let pct = 0;
  let status = '';
  if (r.phase === 'cal') {
    status = 'Se abrió la ventana de calibración de pitch-replay (puede quedar detrás de esta). Marca los puntos de la cancha y pulsa Esc para guardar y cerrar.';
  } else if (r.phase === 'ext') {
    const total = Object.values(EXTRACT.stages).reduce((a, [, w]) => a + w, 0);
    const done = [...r.done].reduce((a, k) => a + EXTRACT.stages[k][1], 0);
    pct = (done / total) * 100;
    const cur = r.current && !r.done.has(r.current) ? EXTRACT.stages[r.current][0] : 'Cargando el video y los modelos (la primera vez descarga unos 100 MB)';
    status = `${cur}… · etapa ${Math.min(r.done.size + 1, 12)} de 12`;
  } else if (r.phase === 'load') {
    pct = 100;
    status = 'Abriendo el tracking en TROPSIQ…';
  }
  exEl('exBarFill').style.width = `${pct.toFixed(1)}%`;
  exEl('exBar').classList.toggle('busy', r.phase !== 'load');
  exEl('exStatus').textContent = status;
  exEl('exTime').textContent = `Tiempo: ${exElapsed(r)}`;
}

/** Traduce el error de pitch-replay a algo que se entienda. */
function exExplain(lastErr) {
  const e = String(lastErr || '');
  const known = [
    [/Install extraction support|ExtractNotInstalled|No module named/i, 'A esta instalación de pitch-replay le faltan librerías de extracción.'],
    [/calibration fps .* does not match/i, 'La calibración guardada es de otro video. Desmarca "Reusar la calibración" y calibra de nuevo.'],
    [/nothing to calibrate/i, 'El tramo elegido está vacío: revisa "Desde" y "Hasta".'],
    [/Unreadable video|could not open|cannot open/i, 'pitch-replay no pudo leer el video.'],
    [/out of memory|CUDA error/i, 'La GPU se quedó sin memoria. Cierra otros programas o prueba con un tramo más corto.'],
    [/keyframe|calibrat/i, `La calibración no es válida: ${e.replace(/^pitch-replay:\s*/, '')}. Vuelve a calibrar con al menos 4 puntos repartidos por la cancha.`],
    [/No space left|Errno 28/i, 'No queda espacio en el disco.'],
    [/ConnectionError|URLError|getaddrinfo|Max retries/i, 'No se pudo descargar el modelo de detección. Revisa la conexión a internet (solo hace falta la primera vez).'],
  ];
  for (const [re, msg] of known) if (re.test(e)) return msg;
  return e ? `pitch-replay terminó con un error: ${e.replace(/^pitch-replay:\s*/, '')}` : 'pitch-replay terminó con un error. Mira el detalle técnico.';
}

async function exStart() {
  const from = exParseTime(exEl('exFrom').value);
  const to = exParseTime(exEl('exTo').value);
  if (Number.isNaN(from) || Number.isNaN(to)) { exEl('exError').textContent = 'Escribe los tiempos como 1:30 o en segundos.'; return; }
  if (from != null && to != null && to <= from) { exEl('exError').textContent = '"Hasta" debe ser después de "Desde".'; return; }
  const range = [];
  if (from) range.push('--start', String(from));
  if (to != null) range.push('--end', String(to));
  const p = ex.paths;
  const skipCal = exEl('exReuseCal').checked && p.calibrationExists;

  exEl('exError').textContent = '';
  exEl('exLog').textContent = '';
  exEl('exProgress').classList.remove('hidden');
  exEl('exSummary').textContent = '';
  ex.running = { phase: skipCal ? 'ext' : 'cal', skipCal, t0: Date.now(), done: new Set(), current: null, lastErr: '', summary: '' };
  ex.running.timer = setInterval(exProgressUpdate, 1000);
  exRenderButtons();
  exProgressUpdate();

  const fail = (msg) => { exEl('exError').textContent = msg; };
  try {
    if (!skipCal) {
      const r = await exRun(['calibrate', ex.video, '-o', p.calibration, ...range]);
      if (r.cancelled) { fail('Cancelaste la calibración.'); return; }
      if (r.code !== 0) { fail(exExplain(ex.running.lastErr)); return; }
      ex.paths = await TAURI.core.invoke('pr_paths', { video: ex.video });
      if (!ex.paths.calibrationExists) { fail('La ventana de calibración se cerró sin guardar.'); return; }
    }
    ex.running.phase = 'ext';
    ex.running.lastErr = '';
    exProgressUpdate();
    const r = await exRun(['extract', ex.video, '-o', p.output, '--calibration', p.calibration, ...range]);
    if (r.cancelled) { fail('Cancelaste la extracción. Lo ya procesado queda guardado y la próxima vez irá más rápido.'); return; }
    if (r.code !== 0) { fail(exExplain(ex.running.lastErr)); return; }
    ex.running.phase = 'load';
    exProgressUpdate();
    const took = exElapsed(ex.running);
    await exLoadOutput(p.output);
    exEl('exSummary').textContent = `Listo en ${took}: el tracking ya está abierto en la pestaña Tracking.${ex.running.summary ? ` ${exSummaryText(ex.running.summary)}` : ''}`;
    ex.paths = await TAURI.core.invoke('pr_paths', { video: ex.video });
    clearInterval(ex.running.timer);
    for (const li of exEl('exSteps').children) { li.classList.add('done'); li.classList.remove('now'); }
    exEl('exStatus').textContent = '';
    exEl('exTime').textContent = '';
  } catch (err) {
    console.error(err);
    fail(String(err?.message || err));
  } finally {
    clearInterval(ex.running?.timer);
    ex.running = null;
    exEl('exBar').classList.remove('busy');
    exRenderAll();
  }
}

/** "usable 1450/1500; people tracks 40; ball frames 900; mean calibration error 0.812 m; …" */
function exSummaryText(s) {
  const usable = /usable (\d+)\/(\d+)/.exec(s);
  const err = /mean calibration error ([\d.]+) m/.exec(s);
  const ball = /ball frames (\d+)/.exec(s);
  const parts = [];
  if (usable) parts.push(`${Math.round((100 * usable[1]) / usable[2])} % de las imágenes con la cancha ubicada`);
  if (ball && usable) parts.push(`balón visto en el ${Math.round((100 * ball[1]) / usable[2])} %`);
  if (err) parts.push(`error medio de calibración ${Number(err[1]).toFixed(1)} m`);
  return parts.length ? `${parts.join(', ')}.` : '';
}

/** Lee la carpeta de salida y la abre como si se hubiera elegido a mano. */
async function exLoadOutput(dir) {
  const files = [];
  for (const name of ['match.json', 'frames.parquet', 'view.parquet']) {
    try {
      const sep = dir.includes('\\') ? '\\' : '/';
      const buf = await TAURI.core.invoke('read_tracking_file', { path: `${dir}${sep}${name}` });
      files.push(new File([buf], name));
    } catch (err) {
      if (name !== 'view.parquet') throw new Error(`No pude leer ${name}: ${err}`);
    }
  }
  await trackingOpenFiles(files);
  if (!trk.data) throw new Error('El tracking extraído no se pudo abrir.');
  if (ex.paths && state.videoName !== ex.paths.videoName) {
    toast(`Tracking cargado. Abre el video "${ex.paths.videoName}" para verlo sincronizado.`);
  }
}

async function exOpenExisting() {
  exEl('exError').textContent = '';
  try {
    await exLoadOutput(ex.paths.output);
    exEl('extractDialog').close();
  } catch (err) {
    exEl('exError').textContent = String(err?.message || err);
  }
}

/* ---------- Conexiones ---------- */

if (TAURI) {
  for (const b of document.querySelectorAll('.only-desktop')) b.classList.remove('hidden');
  exEl('trackExtractBtn').addEventListener('click', openExtractDialog);
  exEl('exPickVideo').addEventListener('click', () => exPickVideo().catch((e) => { exEl('exError').textContent = String(e); }));
  exEl('exPickInstall').addEventListener('click', () => exPickInstall().catch((e) => { exEl('exError').textContent = String(e); }));
  exEl('exRecheck').addEventListener('click', () => exLocate());
  exEl('exReuseCal').addEventListener('change', exRenderButtons);
  exEl('exStart').addEventListener('click', exStart);
  exEl('exCancel').addEventListener('click', () => TAURI.core.invoke('pr_cancel'));
  exEl('exClose').addEventListener('click', () => exEl('extractDialog').close());
  exEl('exOpenExisting').addEventListener('click', exOpenExisting);
  // Con la extracción en marcha, Esc no cierra el panel (se cancela con el botón)
  exEl('extractDialog').addEventListener('cancel', (e) => { if (ex.running) e.preventDefault(); });
}
