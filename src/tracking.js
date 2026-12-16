'use strict';
/*
 * CanchaTag — tracking (posiciones de todas las jugadoras en cada fotograma).
 *
 * Lee carpetas del formato de pitch-replay (match.json + frames.parquet [+ view.parquet])
 * y CSV de tracking de Metrica (RawTrackingData Home/Away), las sincroniza con el video
 * y calcula forma del equipo, línea defensiva, control de espacios, velocidad,
 * distancia y posesión. Las mediciones siguen las reglas de pitch-replay
 * (MIT, © 2026 Sujar Henry, github.com/Sujar-Henry/pitch-replay): solo cuentan posiciones observadas en fotogramas útiles.
 *
 * Coordenadas internas: metros con origen en el centro, +x a la derecha y +y hacia abajo.
 */

const ROLES = ['home', 'away', 'referee', 'ball', 'unknown'];
const R_HOME = 0;
const R_AWAY = 1;
const R_BALL = 3;
const MAX_SPEED = 12;          // m/s; por encima es un salto imposible
const SPRINT_MPS = 7;          // umbral de sprint de pitch-replay (25,2 km/h)
const OWNER_RADIUS = 2.5;      // m entre balón y jugadora para considerar posesión

const trk = {
  data: null,
  selected: null,   // track_id seleccionado en la cancha 2D
  scrubT: 0,        // tiempo del tracking cuando no hay video
  lastKey: '',
  raf: 0,
  geo: null,        // escala del dibujo (para los clics)
};

Object.assign(settings, {
  trkLabels: settings.trkLabels ?? 'num',
  trkShape: settings.trkShape ?? true,
  trkStruct: settings.trkStruct ?? true,
  trkLine: settings.trkLine ?? true,
  trkControl: settings.trkControl ?? false,
  trkTrails: settings.trkTrails ?? false,
  trkAutoLoc: settings.trkAutoLoc ?? true,
});

/* ============================================================
 * Lectura de archivos
 * ============================================================ */
const isTrackingFile = (f) => /(^|[\\/])match\.json$/i.test(f.webkitRelativePath || f.name)
  || /\.parquet$/i.test(f.name) || /\.csv$/i.test(f.name);

async function readParquetColumns(file, columns) {
  const buf = await file.arrayBuffer();
  const chunks = {};
  let n = 0;
  for (const c of columns) chunks[c] = [];
  await hyparquet.parquetRead({
    file: buf,
    columns,
    onChunk: ({ columnName, columnData, rowStart, rowEnd }) => {
      chunks[columnName].push([rowStart, columnData]);
      n = Math.max(n, rowEnd);
    },
  });
  const out = { n };
  for (const c of columns) {
    const arr = new Array(n);
    for (const [start, data] of chunks[c]) for (let i = 0; i < data.length; i++) arr[start + i] = data[i];
    out[c] = arr;
  }
  return out;
}

/** Arma la estructura interna a partir de columnas ya ordenadas por fotograma. */
function buildData(meta, cols) {
  const rows = cols.frame.length;
  const n = meta.n;
  // Ordenar por (frame, track_id) si hace falta
  let sorted = true;
  for (let i = 1; i < rows && sorted; i++) {
    if (cols.frame[i] < cols.frame[i - 1] || (cols.frame[i] === cols.frame[i - 1] && cols.tid[i] < cols.tid[i - 1])) sorted = false;
  }
  let order = null;
  if (!sorted) {
    order = Array.from({ length: rows }, (_, i) => i);
    order.sort((a, b) => cols.frame[a] - cols.frame[b] || cols.tid[a] - cols.tid[b]);
  }
  const pick = (arr, T) => {
    const out = new T(rows);
    for (let i = 0; i < rows; i++) out[i] = arr[order ? order[i] : i];
    return out;
  };
  const d = {
    ...meta,
    frame: pick(cols.frame, Int32Array),
    tid: pick(cols.tid, Int32Array),
    role: pick(cols.role, Uint8Array),
    x: pick(cols.x, Float32Array),
    y: pick(cols.y, Float32Array),
    obs: pick(cols.obs, Uint8Array),
  };
  d.fStart = new Int32Array(n + 1);
  for (let i = 0, f = 0; f <= n; f++) {
    while (i < rows && d.frame[i] < f) i++;
    d.fStart[f] = i;
  }
  d.fStart[n] = rows;
  d.rows = rows;
  precompute(d);
  return d;
}

async function loadPitchReplay(files) {
  const byName = (re) => files.find((f) => re.test(f.webkitRelativePath || f.name));
  const mf = byName(/(^|[\\/])match\.json$/i);
  const ff = byName(/(^|[\\/])frames\.parquet$/i);
  if (!mf || !ff) throw new Error('Faltan match.json o frames.parquet');
  if (typeof hyparquet === 'undefined') throw new Error('No se pudo cargar el lector de .parquet');
  const m = JSON.parse(await mf.text());
  if (m.format_version !== 1) throw new Error(`Formato de tracking no compatible (versión ${m.format_version})`);
  const n = Math.max(0, Math.round(Number(m.n_frames) || 0));
  const fps = Number(m.fps) || 25;
  const c = await readParquetColumns(ff, ['frame', 'track_id', 'role', 'x', 'y', 'observed']);
  const roleCode = (r) => { const i = ROLES.indexOf(String(r)); return i < 0 ? 4 : i; };
  const cols = {
    frame: c.frame.map(Number),
    tid: c.track_id.map(Number),
    role: c.role.map(roleCode),
    x: c.x.map(Number),
    y: c.y.map(Number),
    obs: c.observed.map((v) => (v === true || v === 1 || v === 1n ? 1 : 0)),
  };
  const usable = new Uint8Array(n).fill(1);
  for (const s of m.segments || []) {
    if (s.usable === false) for (let f = Math.max(0, s.start_frame); f <= Math.min(n - 1, s.end_frame); f++) usable[f] = 0;
  }
  let views = null;
  const vf = byName(/(^|[\\/])view\.parquet$/i);
  if (vf) {
    const v = await readParquetColumns(vf, ['frame', 'polygon']);
    views = new Map();
    for (let i = 0; i < v.n; i++) {
      const flat = Array.from(v.polygon[i] || [], Number);
      const poly = [];
      for (let k = 0; k + 1 < flat.length; k += 2) poly.push([flat[k], flat[k + 1]]);
      if (poly.length >= 3) views.set(Number(v.frame[i]), poly);
    }
  }
  const team = (t, def) => ({ name: String(t?.name || def), colour: /^#[0-9a-f]{6}$/i.test(t?.colour) ? t.colour : (def === 'Local' ? '#E63946' : '#2A6FDB') });
  return buildData({
    label: `${m.source || 'pitch-replay'} · ${n} fotogramas`,
    key: `pr:${m.source}:${n}:${fps}`,
    kind: 'pitch-replay',
    n, fps,
    L: Number(m.pitch_length) || 105,
    W: Number(m.pitch_width) || 68,
    home: team(m.home, 'Local'),
    away: team(m.away, 'Visitante'),
    homeAttacks: m.home_attacks === 'right' || m.home_attacks === 'left' ? m.home_attacks : null,
    videoStart: Number(m.video_start_s) || 0,
    usable,
    period: null,
    views,
    // Sin tabla de vista: cancha completa solo para datos abiertos (sin video de origen)
    fullPitch: !views && !m.source_video,
    jersey: null,
  }, cols);
}

/* ---------- Metrica (CSV) ---------- */
function splitCsvLine(line) { return line.split(','); }

function parseMetricaCsv(text) {
  const lines = text.split(/\r?\n/);
  if (lines.length < 4) throw new Error('CSV de Metrica incompleto');
  const r0 = splitCsvLine(lines[0]);
  const r2 = splitCsvLine(lines[2]);
  const team = r0.some((c) => /home/i.test(c)) ? 'home' : r0.some((c) => /away/i.test(c)) ? 'away' : null;
  if (!team || !/^period$/i.test(r2[0]?.trim())) throw new Error('No parece un CSV de tracking de Metrica');
  const cols = [];
  for (let i = 3; i < r2.length; i += 2) {
    const name = r2[i].trim();
    if (!name) continue;
    if (/^ball$/i.test(name)) cols.push({ i, ball: true });
    else {
      const num = parseInt(name.replace(/\D+/g, ''), 10);
      if (Number.isFinite(num)) cols.push({ i, num });
    }
  }
  const out = { team, frames: [], periods: [], times: [], players: cols.filter((c) => !c.ball).map((c) => c.num), rowsX: [], rowsY: [] };
  for (let li = 3; li < lines.length; li++) {
    if (!lines[li]) continue;
    const r = splitCsvLine(lines[li]);
    out.periods.push(Number(r[0]));
    out.frames.push(Number(r[1]));
    out.times.push(Number(r[2]));
    out.rowsX.push(cols.map((c) => parseFloat(r[c.i])));
    out.rowsY.push(cols.map((c) => parseFloat(r[c.i + 1])));
  }
  out.cols = cols;
  return out;
}

async function loadMetrica(files) {
  const parsed = [];
  for (const f of files.filter((x) => /\.csv$/i.test(x.name))) {
    try { parsed.push(parseMetricaCsv(await f.text())); } catch { /* no es Metrica */ }
  }
  const H = parsed.find((p) => p.team === 'home');
  const A = parsed.find((p) => p.team === 'away');
  if (!H || !A) throw new Error('Selecciona los dos CSV de Metrica (Home y Away)');
  const L = 105;
  const W = 68;
  const f0 = Math.min(H.frames[0], A.frames[0]);
  const n = Math.max(H.frames[H.frames.length - 1], A.frames[A.frames.length - 1]) - f0 + 1;
  const fps = H.times.length > 1 && H.times[1] > H.times[0] ? Math.round(1 / (H.times[1] - H.times[0])) : 25;
  const cols = { frame: [], tid: [], role: [], x: [], y: [], obs: [] };
  const period = new Uint8Array(n);
  const push = (f, tid, role, nx, ny) => {
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return;
    cols.frame.push(f); cols.tid.push(tid); cols.role.push(role);
    cols.x.push((nx - 0.5) * L); cols.y.push((ny - 0.5) * W); cols.obs.push(1);
  };
  const jersey = new Map();
  for (const [P, role, base] of [[H, R_HOME, 0], [A, R_AWAY, 100]]) {
    for (let r = 0; r < P.frames.length; r++) {
      const f = P.frames[r] - f0;
      if (f < 0 || f >= n) continue;
      period[f] = P.periods[r];
      P.cols.forEach((c, k) => {
        if (c.ball) { if (role === R_HOME) push(f, 0, R_BALL, P.rowsX[r][k], P.rowsY[r][k]); return; }
        jersey.set(base + c.num, c.num);
        push(f, base + c.num, role, P.rowsX[r][k], P.rowsY[r][k]);
      });
    }
  }
  return buildData({
    label: `Metrica · ${Math.round(n / fps / 60)} min`,
    key: `metrica:${n}:${fps}:${H.players.join('.')}`,
    kind: 'metrica',
    n, fps, L, W,
    home: { name: 'Local', colour: '#E63946' },
    away: { name: 'Visitante', colour: '#2A6FDB' },
    homeAttacks: null,
    videoStart: 0,
    usable: new Uint8Array(n).fill(1),
    period,
    views: null,
    fullPitch: true,
    jersey,
  }, cols);
}

/* ============================================================
 * Precálculos (dirección, distancia, posesión)
 * ============================================================ */
function rowOf(d, f, tid) {
  if (f < 0 || f >= d.n) return -1;
  let lo = d.fStart[f];
  let hi = d.fStart[f + 1] - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = d.tid[mid];
    if (t === tid) return mid;
    if (t < tid) lo = mid + 1; else hi = mid - 1;
  }
  return -1;
}
const okRow = (d, r) => r >= 0 && d.obs[r] && d.usable[d.frame[r]];

function median(a) {
  if (!a.length) return NaN;
  const s = [...a].sort((p, q) => p - q);
  return s[s.length >> 1];
}

/** Dirección de ataque del local (+1 = hacia la derecha) por periodo, como en pitch-replay. */
function inferDirections(d) {
  const groupsByPeriod = new Map();
  const step = Math.max(1, Math.round(d.fps / 5));
  for (let f = 0; f < d.n; f += step) {
    if (!d.usable[f]) continue;
    let hx = 0; let hn = 0; let ax = 0; let an = 0;
    for (let r = d.fStart[f]; r < d.fStart[f + 1]; r++) {
      if (!d.obs[r]) continue;
      if (d.role[r] === R_HOME) { hx += d.x[r]; hn++; } else if (d.role[r] === R_AWAY) { ax += d.x[r]; an++; }
    }
    if (hn < 4 || an < 4) continue;
    const p = d.period ? d.period[f] : 0;
    if (!groupsByPeriod.has(p)) groupsByPeriod.set(p, []);
    groupsByPeriod.get(p).push(hx / hn - ax / an);
  }
  const dirs = new Map();
  for (const [p, diffs] of groupsByPeriod) {
    const m = median(diffs);
    if (Math.abs(m) >= 3) dirs.set(p, m < 0 ? 1 : -1);
  }
  return dirs;
}

function precompute(d) {
  // Dirección
  if (d.homeAttacks) d.dirs = new Map([[0, d.homeAttacks === 'right' ? 1 : -1]]);
  else d.dirs = inferDirections(d);
  d.dirSource = d.homeAttacks ? 'metadatos' : d.dirs.size ? 'inferida' : 'desconocida';

  // Distancia acumulada por fila (pasos de un fotograma, ambos observados y plausibles)
  d.cum = new Float32Array(d.rows);
  const lastRow = new Map();
  for (let f = 0; f < d.n; f++) {
    for (let r = d.fStart[f]; r < d.fStart[f + 1]; r++) {
      if (d.role[r] === R_BALL) continue;
      const t = d.tid[r];
      const p = lastRow.get(t);
      let cum = p == null ? 0 : d.cum[p];
      if (p != null && d.frame[p] === f - 1 && okRow(d, p) && okRow(d, r)) {
        const step = Math.hypot(d.x[r] - d.x[p], d.y[r] - d.y[p]);
        if (step * d.fps <= MAX_SPEED) cum += step;
      }
      d.cum[r] = cum;
      lastRow.set(t, r);
    }
  }

  // Posesión (jugadora observada más cercana al balón, ≤ 2,5 m) y pases acumulados
  d.owner = new Int32Array(d.n).fill(-1);
  d.ownerRole = new Int8Array(d.n).fill(-1);
  d.possCum = new Int32Array(d.n * 2);
  d.passCum = new Int32Array(d.n * 2);
  let prevTid = -1;
  let prevRole = -1;
  const acc = [0, 0];
  const passes = [0, 0];
  for (let f = 0; f < d.n; f++) {
    if (d.usable[f]) {
      let b = -1;
      for (let r = d.fStart[f]; r < d.fStart[f + 1]; r++) if (d.role[r] === R_BALL && d.obs[r]) { b = r; break; }
      if (b >= 0) {
        let best = OWNER_RADIUS;
        let who = -1;
        for (let r = d.fStart[f]; r < d.fStart[f + 1]; r++) {
          if (!d.obs[r] || d.role[r] > R_AWAY) continue;
          const dist = Math.hypot(d.x[r] - d.x[b], d.y[r] - d.y[b]);
          if (dist <= best) { best = dist; who = r; }
        }
        if (who >= 0) {
          d.owner[f] = d.tid[who];
          d.ownerRole[f] = d.role[who];
          acc[d.role[who]]++;
          if (prevTid >= 0 && prevTid !== d.tid[who] && prevRole === d.role[who]) passes[d.role[who]]++;
          prevTid = d.tid[who];
          prevRole = d.role[who];
        }
      }
    }
    d.possCum[f * 2] = acc[0]; d.possCum[f * 2 + 1] = acc[1];
    d.passCum[f * 2] = passes[0]; d.passCum[f * 2 + 1] = passes[1];
  }

  // Saque inicial: primer fotograma útil con el balón observado cerca del centro
  d.kickoff = 0;
  for (let f = 0; f < d.n; f++) {
    const r = rowOf(d, f, ballTid(d, f));
    if (r >= 0 && d.obs[r] && Math.hypot(d.x[r], d.y[r]) < 3) { d.kickoff = f; break; }
  }
}

function ballTid(d, f) {
  for (let r = d.fStart[f]; r < d.fStart[f + 1]; r++) if (d.role[r] === R_BALL) return d.tid[r];
  return -9;
}

/* ============================================================
 * Mediciones del fotograma actual
 * ============================================================ */
/** Ajustes del tracking guardados en el proyecto (se crean si el partido aún no los tiene). */
function cfg() {
  const d = trk.data;
  const t = state.project.tracking;
  if (d && (!t || t.key !== d.key)) {
    state.project.tracking = { key: d.key, label: d.label, offset: d.videoStart, team: 'home', flip: false };
    save();
  }
  return state.project.tracking;
}

/** +1 si el local ataca hacia la derecha en ese fotograma, −1 si hacia la izquierda, null si no se sabe. */
function homeSign(d, f) {
  const p = d.period ? d.period[f] : 0;
  let s = d.dirs.get(p) ?? (d.dirs.size === 1 ? [...d.dirs.values()][0] : null);
  if (s == null) return null;
  if (cfg()?.flip) s = -s;
  return s;
}
const teamSign = (d, f, role) => { const s = homeSign(d, f); return s == null ? null : role === R_HOME ? s : -s; };

function teamPoints(d, f, role) {
  const pts = [];
  for (let r = d.fStart[f]; r < d.fStart[f + 1]; r++) if (d.role[r] === role && d.obs[r]) pts.push([d.x[r], d.y[r]]);
  return pts;
}

function keeperExcluded(d, pts, sign) {
  if (sign == null || pts.length < 2) return pts;
  const depth = pts.map((p) => sign * p[0]);
  const order = depth.map((_, i) => i).sort((a, b) => depth[a] - depth[b]);
  const [i, j] = order;
  if (depth[i] + d.L / 2 >= 0 && depth[i] + d.L / 2 <= 16.5 && Math.abs(pts[i][1]) <= 20.16 && depth[j] - depth[i] >= 3) {
    return pts.filter((_, k) => k !== i);
  }
  return pts;
}

function hull(points) {
  const pts = [...new Map(points.map((p) => [`${p[0]},${p[1]}`, p])).values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return [];
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (seq) => {
    const h = [];
    for (const p of seq) {
      while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], p) <= 0) h.pop();
      h.push(p);
    }
    return h;
  };
  const lower = half(pts);
  const upper = half([...pts].reverse());
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

function shapeOf(points) {
  if (points.length < 4) return null;
  const h = hull(points);
  let area = 0;
  for (let i = 0; i < h.length; i++) {
    const a = h[i];
    const b = h[(i + 1) % h.length];
    area += a[0] * b[1] - a[1] * b[0];
  }
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return {
    n: points.length,
    width: Math.max(...ys) - Math.min(...ys),
    length: Math.max(...xs) - Math.min(...xs),
    area: Math.abs(area) / 2,
    hull: h,
  };
}

function visiblePolygon(d, f) {
  if (d.views) return d.views.get(f) || null;
  return d.fullPitch ? [[-d.L / 2, -d.W / 2], [d.L / 2, -d.W / 2], [d.L / 2, d.W / 2], [-d.L / 2, d.W / 2]] : null;
}

function inside(poly, x, y) {
  let pos = true;
  let neg = true;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const c = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
    if (c < -1e-6) pos = false;
    if (c > 1e-6) neg = false;
  }
  return pos || neg;
}

function defensiveLine(d, f, pts, sign) {
  if (sign == null || pts.length < 4) return null;
  let x = pts[0][0];
  for (const p of pts) if (sign * p[0] < sign * x) x = p[0];
  const poly = visiblePolygon(d, f);
  const edge = d.W / 2 - 0.5;
  if (!poly || !inside(poly, x - sign * 5, -edge) || !inside(poly, x - sign * 5, edge)) return null;
  return { x, height: sign * x + d.L / 2 };
}

function spaceControl(d, f, home, away) {
  if (home.length < 3 || away.length < 3) return null;
  const poly = visiblePolygon(d, f);
  if (!poly) return null;
  const nx = Math.round(d.L);
  const ny = Math.round(d.W);
  const grid = new Int8Array(nx * ny);
  let vis = 0;
  const cnt = [0, 0];
  for (let j = 0; j < ny; j++) {
    const y = ((j + 0.5) / ny - 0.5) * d.W;
    for (let i = 0; i < nx; i++) {
      const x = ((i + 0.5) / nx - 0.5) * d.L;
      const k = j * nx + i;
      if (d.views && !inside(poly, x, y)) { grid[k] = -1; continue; }
      vis++;
      let dh = Infinity;
      let da = Infinity;
      for (const p of home) { const v = (p[0] - x) ** 2 + (p[1] - y) ** 2; if (v < dh) dh = v; }
      for (const p of away) { const v = (p[0] - x) ** 2 + (p[1] - y) ** 2; if (v < da) da = v; }
      grid[k] = dh < da ? 0 : da < dh ? 1 : -1;
      if (grid[k] >= 0) cnt[grid[k]]++;
    }
  }
  if (!vis) return null;
  return { grid, nx, ny, share: [cnt[0] / vis, cnt[1] / vis] };
}

/** Velocidad suavizada (desplazamiento centrado en 0,6 s), en m/s, o null si falta algún dato. */
function speedAt(d, f, tid) {
  const k = Math.max(1, Math.round((0.6 * d.fps) / 2));
  for (let g = f - k; g <= f + k; g++) if (!okRow(d, rowOf(d, g, tid))) return null;
  const a = rowOf(d, f - k, tid);
  const b = rowOf(d, f + k, tid);
  const v = (Math.hypot(d.x[b] - d.x[a], d.y[b] - d.y[a]) * d.fps) / (2 * k);
  return v <= MAX_SPEED ? v : null;
}

/* ============================================================
 * Sincronización con el video
 * ============================================================ */
function trackingTime() {
  const d = trk.data;
  if (!d) return null;
  return hasVideo() ? video.currentTime - (cfg()?.offset ?? d.videoStart) : trk.scrubT;
}
function frameAtTime(t) {
  const d = trk.data;
  if (!d || t == null) return null;
  const f = Math.round(t * d.fps);
  return f >= 0 && f < d.n ? f : null;
}
const currentFrame = () => frameAtTime(trackingTime());

const ourRole = () => (cfg()?.team === 'away' ? R_AWAY : R_HOME);

/** Convierte una posición del tracking a la mini-cancha (0–100, nuestro equipo ataca →). */
function toLoc(d, f, x, y) {
  const team = ourRole();
  const s = teamSign(d, f, team) ?? 1;
  return { x: round(clamp(((s * x) / d.L + 0.5) * 100, 0, 100)), y: round(clamp(((s * y) / d.W + 0.5) * 100, 0, 100)) };
}

/* ============================================================
 * Fase 2: ubicación automática con el balón
 * ============================================================ */
function ballNear(d, f0) {
  const span = Math.round(0.4 * d.fps);
  for (let k = 0; k <= span; k++) {
    for (const f of k ? [f0 - k, f0 + k] : [f0]) {
      if (f < 0 || f >= d.n || !d.usable[f]) continue;
      for (let r = d.fStart[f]; r < d.fStart[f + 1]; r++) if (d.role[r] === R_BALL && d.obs[r]) return { f, r };
    }
  }
  return null;
}

/** Rellena ubicación, zona, carril y jugadora de un evento a partir del tracking. Devuelve un resumen o null. */
function trackingLocate(ev, { quiet = false } = {}) {
  const d = trk.data;
  if (!d) return null;
  const f0 = frameAtTime(hasVideo() ? ev.t - (cfg()?.offset ?? d.videoStart) : trk.scrubT);
  if (f0 == null) return null;
  const hit = ballNear(d, f0);
  if (!hit) { if (!quiet) toast('No hay balón visible en ese momento del tracking'); return null; }
  ev.loc = toLoc(d, hit.f, d.x[hit.r], d.y[hit.r]);
  const parts = ['ubicación'];
  if (autoZoneFromLoc(ev)) parts.push('zona y carril');
  // Jugadora de nuestro equipo más cercana al balón (si el tracking trae dorsales)
  const team = ourRole();
  let best = 3;
  let who = -1;
  for (let r = d.fStart[hit.f]; r < d.fStart[hit.f + 1]; r++) {
    if (d.role[r] !== team || !d.obs[r]) continue;
    const dist = Math.hypot(d.x[r] - d.x[hit.r], d.y[r] - d.y[hit.r]);
    if (dist <= best) { best = dist; who = r; }
  }
  if (who >= 0 && d.jersey?.has(d.tid[who])) {
    const name = markPlayer(ev, String(d.jersey.get(d.tid[who])));
    if (name) parts.push(name);
  }
  return parts.join(', ');
}

/** Llamado por tagCategory al crear un evento. */
function trackingAutoTag(ev) {
  if (!trk.data || !settings.trkAutoLoc) return;
  const res = trackingLocate(ev, { quiet: true });
  if (res) setTimeout(() => toast(`Desde el tracking: ${res}`), 0);
}

/* ============================================================
 * Integración con el resto de TROPSIQ (mini-cancha, mapa, selección)
 * ============================================================ */
const videoToTrack = (t) => t - (cfg()?.offset ?? trk.data?.videoStart ?? 0);
const jerseyOf = (d, tid) => (d.jersey?.has(tid) ? String(d.jersey.get(tid)) : '');
const playerName = (d, tid) => (jerseyOf(d, tid) ? `#${jerseyOf(d, tid)}` : `ID ${tid}`);

/** Posiciones de todas las jugadoras y el balón en un segundo del video, en coordenadas de la mini-cancha. */
function trackingSnapshot(videoT) {
  const d = trk.data;
  if (!d || !hasVideo()) return null;
  const f = frameAtTime(videoToTrack(videoT));
  if (f == null || !d.usable[f]) return null;
  const out = [];
  const colours = [d.home.colour, d.away.colour];
  for (let r = d.fStart[f]; r < d.fStart[f + 1]; r++) {
    if (!d.obs[r] || (d.role[r] > R_AWAY && d.role[r] !== R_BALL)) continue;
    const p = toLoc(d, f, d.x[r], d.y[r]);
    if (d.role[r] === R_BALL) out.push({ ...p, ball: true });
    else {
      const team = d.role[r] === R_HOME ? d.home.name : d.away.name;
      out.push({ ...p, colour: colours[d.role[r]], label: `${playerName(d, d.tid[r])} · ${team}`, focus: d.tid[r] === trk.selected });
    }
  }
  out.sort((a, b) => (a.ball ? 1 : 0) - (b.ball ? 1 : 0) || (a.focus ? 1 : 0) - (b.focus ? 1 : 0));
  return out;
}

/** Resalta en la cancha 2D a la jugadora vinculada a un evento o sugerencia. */
function trackingFocus(tid) {
  if (!trk.data || tid == null) return;
  trk.selected = tid;
  renderTracking(true);
}

/**
 * Puntos para el mapa de calor de movimiento de la jugadora seleccionada:
 * durante los clips filtrados si hay filtro, o todo el partido si no. 2 muestras por segundo.
 */
function trackingMovePoints(evs) {
  const d = trk.data;
  if (!d || trk.selected == null) return { pts: [], label: '' };
  const filtered = state.filters.conds.length > 0;
  const off = cfg()?.offset ?? d.videoStart;
  const wins = filtered ? evs.map((e) => [e.start - off, e.end - off]) : [[0, (d.n - 1) / d.fps]];
  const step = Math.max(1, Math.round(d.fps / 2));
  const pts = [];
  for (const [a, b] of wins) {
    for (let f = Math.max(0, Math.ceil(a * d.fps)); f <= Math.min(d.n - 1, Math.floor(b * d.fps)) && pts.length < 20000; f += step) {
      const r = rowOf(d, f, trk.selected);
      if (okRow(d, r)) { const p = toLoc(d, f, d.x[r], d.y[r]); pts.push([p.x, p.y]); }
    }
  }
  const scope = filtered ? `en ${evs.length} clip${evs.length === 1 ? '' : 's'} filtrado${evs.length === 1 ? '' : 's'}` : 'en todo el partido';
  return { pts, label: `Movimiento de ${playerName(d, trk.selected)} ${scope} · ${pts.length} muestras (2 por segundo, solo en cámara)` };
}

/* ============================================================
 * Detección de situaciones (sugerencias para validar)
 *
 * Todo sale de los datos que el tracking ya calcula: posesión por cercanía al balón,
 * posiciones observadas, velocidad suavizada y dirección de ataque. Son heurísticas,
 * no un modelo entrenado: por eso cada detección es una SUGERENCIA con su confianza,
 * y solo el cuerpo técnico la convierte en evento.
 * ============================================================ */
const DETECT = {
  gapS: 1.0,          // huecos sin dueño del balón dentro de una misma posesión
  minOwnS: 0.32,      // posesiones más cortas se tratan como ruido de cercanía
  switchS: 3,         // máximo entre la última posesión de un equipo y la primera del otro
  windowS: 8,         // ventana para medir el avance tras una transición
  pressR: 12,         // radio de presión (m)
  pressN: 3,          // jugadoras propias en ese radio
  pressS: 1.2,
  zoneR: 15,          // radio para contar superioridades (m)
  zoneS: 2,
  sprintS: 1.0,       // sprint: ≥ 25,2 km/h sostenido (umbral de pitch-replay)
  debounceS: 10,
};

const zoneWord = (x) => (x < 100 / 3 ? 'tercio defensivo' : x < 200 / 3 ? 'tercio medio' : 'último tercio');
const laneWord = (y) => (y < 100 / 3 ? 'izquierdo' : y < 200 / 3 ? 'central' : 'derecho');
const sleep0 = () => new Promise((r) => setTimeout(r, 0));

function ballRow(d, f) {
  if (f < 0 || f >= d.n || !d.usable[f]) return -1;
  for (let r = d.fStart[f]; r < d.fStart[f + 1]; r++) if (d.role[r] === R_BALL && d.obs[r]) return r;
  return -1;
}

/** Trayectoria del balón (o de una jugadora) en coordenadas de mini-cancha, ~2,5 puntos por segundo. */
function pathOf(d, f0, f1, tid = null) {
  const out = [];
  const step = Math.max(1, Math.round(d.fps * 0.4));
  for (let f = Math.max(0, f0); f <= Math.min(d.n - 1, f1); f += step) {
    const r = tid == null ? ballRow(d, f) : rowOf(d, f, tid);
    if (r < 0 || !okRow(d, r)) continue;
    const p = toLoc(d, f, d.x[r], d.y[r]);
    out.push([p.x, p.y]);
  }
  return out;
}

/** Posesiones por equipo: rachas de fotogramas con dueño, sin el ruido de los roces cortos. */
function possessionRuns(d) {
  const gap = Math.round(DETECT.gapS * d.fps);
  const minOwn = Math.max(2, Math.round(DETECT.minOwnS * d.fps));
  const raw = [];
  let cur = null;
  for (let f = 0; f < d.n; f++) {
    const t = d.ownerRole[f];
    if (t !== R_HOME && t !== R_AWAY) continue;
    if (cur && cur.team === t && f - cur.last <= gap) { cur.last = f; cur.count++; continue; }
    cur = { team: t, first: f, last: f, count: 1 };
    raw.push(cur);
  }
  const merged = [];
  for (const x of raw.filter((q) => q.count >= minOwn)) {
    const m = merged[merged.length - 1];
    if (m && m.team === x.team && x.first - m.last <= Math.round(DETECT.switchS * d.fps)) { m.last = x.last; m.count += x.count; } else merged.push({ ...x });
  }
  return merged;
}

/** Cuenta jugadoras observadas de cada equipo a menos de R metros de un punto. */
function countNear(d, f, x, y, R) {
  const n = [0, 0];
  for (let r = d.fStart[f]; r < d.fStart[f + 1]; r++) {
    if (!d.obs[r] || d.role[r] > R_AWAY) continue;
    if (Math.hypot(d.x[r] - x, d.y[r] - y) <= R) n[d.role[r]]++;
  }
  return n;
}

async function detectSituations(d, job) {
  const out = [];
  const ours = ourRole();
  const fps = d.fps;
  const sec = (f) => f / fps;
  const dirKnown = d.dirSource !== 'desconocida';
  const add = (o) => out.push({ team: ours === R_HOME ? 'home' : 'away', tid: null, num: '', path: [], ...o });
  const tick = async (k) => { job.k = k; job.onProgress?.(k); await sleep0(); };

  // 1) Transiciones: cambios de posesión estables entre equipos
  const runs = possessionRuns(d);
  await tick(0.1);
  for (let i = 1; i < runs.length; i++) {
    const A = runs[i - 1];
    const B = runs[i];
    if (A.team === B.team || B.first - A.last > DETECT.switchS * fps) continue;
    const f = B.first;
    const br = ballRow(d, f) >= 0 ? ballRow(d, f) : ballNear(d, f)?.r ?? -1;
    const loc = br >= 0 ? toLoc(d, d.frame[br], d.x[br], d.y[br]) : null;
    const fEnd = Math.min(B.last, f + Math.round(DETECT.windowS * fps));
    const path = pathOf(d, f, fEnd);
    const gain = B.team === ours;
    // avance hacia la portería rival del equipo que recupera (en metros)
    let adv = 0;
    let advT = 0;
    if (loc && path.length && dirKnown) {
      for (let k = 0; k < path.length; k++) {
        const m = ((gain ? path[k][0] - loc.x : loc.x - path[k][0]) / 100) * d.L;
        if (m > adv) { adv = m; advT = (k * Math.max(1, Math.round(fps * 0.4))) / fps; }
      }
    }
    const who = gain ? d.owner[f] : d.owner[A.last];
    const num = who >= 0 ? jerseyOf(d, who) : '';
    const fast = adv >= 25 && advT <= DETECT.windowS;
    const conf = clamp(Math.min(A.count, B.count) / (1.2 * fps), 0.3, 1) * (loc ? 1 : 0.75);
    add({
      kind: gain ? 'recovery' : 'loss',
      tt: sec(f), t0: sec(f) - 3, t1: sec(f) + 7,
      conf,
      label: gain ? (fast ? 'Transición ofensiva rápida' : 'Transición ofensiva') : (fast ? 'Transición defensiva: rival avanza rápido' : 'Transición defensiva'),
      detail: `${gain ? 'Recuperación' : 'Pérdida'}${loc ? ` en ${zoneWord(loc.x)}` : ''}${adv >= 15 ? ` · ${gain ? '' : 'rival '}+${Math.round(adv)} m en ${advT.toFixed(1)} s` : ''}${num ? ` · #${num}` : ''}`,
      tid: who >= 0 ? who : null,
      num,
      loc: loc && path.length > 1 ? { ...loc, x2: path[path.length - 1][0], y2: path[path.length - 1][1] } : loc,
      path,
    });
    if (job.cancelled) return out;
  }
  await tick(0.25);

  // 2) Llegadas al último tercio y 3) presión alta (necesitan la dirección de ataque)
  if (dirKnown) {
    const step = Math.max(1, Math.round(fps / 5));
    let lastEntry = -Infinity;
    let lastPress = -Infinity;
    for (const run of runs) {
      if (job.cancelled) return out;
      if (run.team === ours) {
        // primera vez que el balón entra al último tercio tras estar en campo propio o medio
        let wasBelow = false;
        for (let f = run.first; f <= run.last; f += step) {
          const br = ballRow(d, f);
          if (br < 0) continue;
          const p = toLoc(d, f, d.x[br], d.y[br]);
          if (p.x < 60) wasBelow = true;
          else if (p.x >= 200 / 3 && wasBelow && sec(f) - lastEntry >= DETECT.debounceS) {
            lastEntry = sec(f);
            wasBelow = false;
            const who = d.owner[f];
            add({
              kind: 'finalThird', tt: sec(f), t0: sec(f) - 6, t1: sec(f) + 6,
              conf: clamp(0.55 + (run.count / fps) / 20, 0.55, 0.95),
              label: 'Llegada al último tercio',
              detail: `Por el carril ${laneWord(p.y)}${who >= 0 && d.ownerRole[f] === ours && jerseyOf(d, who) ? ` · #${jerseyOf(d, who)}` : ''}`,
              tid: who >= 0 && d.ownerRole[f] === ours ? who : null,
              num: who >= 0 && d.ownerRole[f] === ours ? jerseyOf(d, who) : '',
              loc: p,
              path: pathOf(d, f - Math.round(4 * fps), f + Math.round(3 * fps)),
            });
          }
        }
      } else {
        // presión alta: el rival tiene el balón en su campo y lo rodean varias de las nuestras
        let since = -1;
        for (let f = run.first; f <= run.last + step; f += step) {
          const br = f <= run.last ? ballRow(d, f) : -1;
          let ok = false;
          let n = [0, 0];
          let p = null;
          if (br >= 0) {
            p = toLoc(d, f, d.x[br], d.y[br]);
            n = countNear(d, f, d.x[br], d.y[br], DETECT.pressR);
            ok = p.x >= 60 && n[ours] >= DETECT.pressN;
          }
          if (ok && since < 0) since = f;
          if (!ok && since >= 0) {
            if (sec(f - since) >= DETECT.pressS && sec(since) - lastPress >= DETECT.debounceS) {
              lastPress = sec(since);
              const r0 = ballRow(d, since);
              const p0 = toLoc(d, since, d.x[r0], d.y[r0]);
              // ¿recuperamos en los 5 s siguientes?
              const next = runs.find((q) => q.first > run.last - 1 && q.team === ours);
              const won = next && sec(next.first - run.last) <= 5 && next.first - since <= Math.round(8 * fps);
              const nMax = countNear(d, since, d.x[r0], d.y[r0], DETECT.pressR)[ours];
              add({
                kind: 'press', tt: sec(since), t0: sec(since) - 3, t1: sec(f) + 4,
                conf: clamp(0.5 + (won ? 0.3 : 0) + sec(f - since) / 10, 0.5, 0.95),
                label: won ? 'Presión alta con recuperación' : 'Presión alta',
                detail: `${nMax} propias a menos de ${DETECT.pressR} m del balón · ${sec(f - since).toFixed(1)} s${won ? ` · recuperación en ${sec(next.first - since).toFixed(1)} s` : ''}`,
                loc: p0,
                path: pathOf(d, since, f),
              });
            }
            since = -1;
          }
        }
      }
    }
  }
  await tick(0.4);

  // 4) Superioridad / inferioridad numérica cerca del balón
  {
    const step = Math.max(1, Math.round(fps / 5));
    let sign = 0;
    let since = -1;
    let best = null;
    const last = { 1: -Infinity, '-1': -Infinity };
    const flush = (fEnd) => {
      if (sign && since >= 0 && sec(fEnd - since) >= DETECT.zoneS && sec(since) - last[sign] >= DETECT.debounceS && best) {
        last[sign] = sec(since);
        add({
          kind: sign > 0 ? 'overload' : 'underload', tt: sec(best.f), t0: sec(since) - 2, t1: sec(fEnd) + 2,
          conf: clamp(0.45 + Math.abs(best.diff) * 0.12 + sec(fEnd - since) / 20, 0.45, 0.95),
          label: sign > 0 ? 'Superioridad junto al balón' : 'Inferioridad junto al balón',
          detail: `${best.n[ours]} vs ${best.n[1 - ours]} a menos de ${DETECT.zoneR} m · ${zoneWord(best.p.x)}, carril ${laneWord(best.p.y)}`,
          loc: best.p,
        });
      }
      sign = 0; since = -1; best = null;
    };
    for (let f = 0; f < d.n; f += step) {
      if (job.cancelled) return out;
      if (f % 6000 < step) await tick(0.4 + 0.25 * (f / d.n));
      const br = ballRow(d, f);
      let s = 0;
      let cur = null;
      if (br >= 0 && d.ownerRole[f] >= 0) {
        const n = countNear(d, f, d.x[br], d.y[br], DETECT.zoneR);
        const diff = n[ours] - n[1 - ours];
        if (Math.abs(diff) >= 2 && Math.max(n[0], n[1]) >= 3) { s = Math.sign(diff); cur = { f, n, diff, p: toLoc(d, f, d.x[br], d.y[br]) }; }
      }
      if (s !== sign) { flush(f); if (s) { sign = s; since = f; } }
      if (cur && (!best || Math.abs(cur.diff) > Math.abs(best.diff))) best = cur;
    }
    flush(d.n - 1);
  }

  // 5) Sprints de nuestras jugadoras
  {
    const step = Math.max(1, Math.round(fps / 5));
    const open = new Map(); // tid -> { f0, last, peak }
    const finish = (tid, o) => {
      if (sec(o.last - o.f0) < DETECT.sprintS) return;
      const r0 = rowOf(d, o.f0, tid);
      const r1 = rowOf(d, o.last, tid);
      if (r0 < 0 || r1 < 0) return;
      const a = toLoc(d, o.f0, d.x[r0], d.y[r0]);
      const b = toLoc(d, o.last, d.x[r1], d.y[r1]);
      const dist = Math.max(0, d.cum[r1] - d.cum[r0]);
      add({
        kind: 'sprint', tt: sec(o.f0), t0: sec(o.f0) - 2, t1: sec(o.last) + 2,
        conf: clamp(0.5 + sec(o.last - o.f0) / 6 + (o.peak - SPRINT_MPS) / 10, 0.5, 0.95),
        label: `Sprint ${playerName(d, tid)}`,
        detail: `${Math.round(dist)} m en ${sec(o.last - o.f0).toFixed(1)} s · máx. ${Math.round(o.peak * 3.6)} km/h · hacia ${zoneWord(b.x)}`,
        tid, num: jerseyOf(d, tid),
        loc: { ...a, x2: b.x, y2: b.y },
        path: pathOf(d, o.f0, o.last, tid),
      });
    };
    for (let f = 0; f < d.n; f += step) {
      if (job.cancelled) return out;
      if (f % 6000 < step) await tick(0.65 + 0.33 * (f / d.n));
      if (!d.usable[f]) continue;
      for (let r = d.fStart[f]; r < d.fStart[f + 1]; r++) {
        if (d.role[r] !== ours || !d.obs[r]) continue;
        const tid = d.tid[r];
        const v = speedAt(d, f, tid);
        const o = open.get(tid);
        if (v != null && v >= SPRINT_MPS) {
          if (o && f - o.last <= 2 * step) { o.last = f; o.peak = Math.max(o.peak, v); } else { if (o) finish(tid, o); open.set(tid, { f0: f, last: f, peak: v }); }
        } else if (o && f - o.last > 2 * step) { finish(tid, o); open.delete(tid); }
      }
    }
    for (const [tid, o] of open) finish(tid, o);
  }
  await tick(1);
  return out;
}

/** Botón "Detectar situaciones": corre la detección sin bloquear la interfaz y guarda las sugerencias. */
async function trackingDetect() {
  const d = trk.data;
  if (!d) { toast('Primero abre el tracking del partido'); return; }
  if (trk.detecting) return;
  const job = { cancelled: false, k: 0 };
  trk.detecting = job;
  const btns = [$('#sugDetect')];
  const label = (k) => { for (const b of btns) { b.disabled = true; b.textContent = `Detectando… ${Math.round(k * 100)}%`; } };
  job.onProgress = label;
  label(0);
  try {
    const found = await detectSituations(d, job);
    if (job.cancelled) return;
    const c = cfg();
    const kept = sugs().filter((s) => s.status !== 'pending' || s.trackKey !== d.key);
    const dup = (n) => kept.some((s) => s.trackKey === d.key && s.kind === n.kind && Math.abs(s.tt - n.tt) < 2);
    const fresh = found.filter((n) => !dup(n)).map((n) => normalizeSuggestion({
      ...n, id: uid(), trackKey: d.key, offset: c.offset, t0: Math.max(0, n.t0), status: 'pending',
    }, new Set())).filter(Boolean);
    state.project.suggestions = [...kept, ...fresh].sort((a, b) => a.tt - b.tt);
    state.sugFilter.status = 'pending';
    state.sugChecked.clear();
    commit();
    const byKind = {};
    for (const s of fresh) byKind[s.kind] = (byKind[s.kind] || 0) + 1;
    const summary = Object.entries(byKind).map(([k, n]) => `${SIT_KINDS[k].short.toLowerCase()} ${n}`).join(', ');
    setListMode('sug');
    toast(fresh.length ? `${fresh.length} situaciones propuestas (${summary}). Revísalas y acepta las que quieras.` : 'No se encontraron situaciones nuevas.');
    if (d.dirSource === 'desconocida') setTimeout(() => toast('Sin dirección de ataque: no se buscaron llegadas al último tercio ni presiones.'), 3000);
  } catch (err) {
    console.error(err);
    toast(`No se pudo analizar el tracking: ${err.message}`);
  } finally {
    trk.detecting = null;
    for (const b of btns) { b.textContent = '🔍 Detectar situaciones'; b.disabled = false; }
    renderSuggestions();
  }
}

/* ============================================================
 * Estructura del equipo: posiciones medias, líneas y formación
 *
 * Se promedia la posición de cada jugadora en un tramo (solo fotogramas en cámara),
 * se aparta a la arquera y se agrupan las demás por profundidad en 3 o 4 líneas
 * (defensa, medio(s), ataque). De ahí salen la formación (4-3-3, 4-2-3-1…), la altura
 * del bloque, el largo, el ancho y la distancia entre líneas.
 * Todo se expresa con nuestro equipo atacando hacia la derecha.
 * ============================================================ */
const SHAPE = {
  sampleHz: 5,        // muestras por segundo
  maxSamples: 3000,   // tope de instantes por cálculo (el partido completo se muestrea más espaciado)
  minShare: 0.3,      // una jugadora cuenta si aparece en al menos el 30 % de los instantes
  liveWinS: 2,        // capa "Estructura" en vivo: media de ±2 s
  windowS: 5,         // vista Estructura, tramo "instante actual": ±5 s
  gkDepth: 22,        // la arquera: la más retrasada, a menos de 22 m de su portería…
  gkGap: 5,           // …y al menos 5 m por detrás de la siguiente
};

const shp = { range: 'window', phase: 'all', rival: true, lastKey: '' };

/** Equipo con el balón en cada fotograma (0 local, 1 visitante, −1 no se sabe), arrastrando la última posesión hasta 3 s. */
function phaseOf(d) {
  if (d.phase) return d.phase;
  const ph = new Int8Array(d.n).fill(-1);
  const gap = Math.round(3 * d.fps);
  let last = -1;
  let lastF = -Infinity;
  for (let f = 0; f < d.n; f++) {
    if (d.ownerRole[f] >= 0) { last = d.ownerRole[f]; lastF = f; }
    if (last >= 0 && f - lastF <= gap && d.usable[f]) ph[f] = last;
  }
  d.phase = ph;
  return ph;
}

/** Divide valores ordenados en k grupos seguidos con la menor varianza interna (programación dinámica exacta). */
function splitLines(vals, k) {
  const n = vals.length;
  const pre = [0];
  const pre2 = [0];
  for (const v of vals) { pre.push(pre[pre.length - 1] + v); pre2.push(pre2[pre2.length - 1] + v * v); }
  const cost = (i, j) => { const sum = pre[j] - pre[i]; return pre2[j] - pre2[i] - (sum * sum) / (j - i); };
  const dp = Array.from({ length: k + 1 }, () => new Array(n + 1).fill(Infinity));
  const cut = Array.from({ length: k + 1 }, () => new Array(n + 1).fill(0));
  dp[0][0] = 0;
  for (let g = 1; g <= k; g++) {
    for (let j = g; j <= n; j++) {
      for (let i = g - 1; i < j; i++) {
        const c = dp[g - 1][i] + cost(i, j);
        if (c < dp[g][j]) { dp[g][j] = c; cut[g][j] = i; }
      }
    }
  }
  const groups = [];
  let j = n;
  for (let g = k; g >= 1; g--) {
    const i = cut[g][j];
    groups.unshift(Array.from({ length: j - i }, (_, q) => i + q));
    j = i;
  }
  return { groups, sse: dp[k][n] };
}

const meanOf = (a) => a.reduce((x, y) => x + y, 0) / a.length;

/** Líneas, formación y medidas de un equipo a partir de sus posiciones medias. */
function teamLines(d, list, frames, attacksRight) {
  const minN = Math.max(1, frames * SHAPE.minShare);
  const players = list.filter((o) => o.n >= minN).sort((a, b) => b.n - a.n).slice(0, 11).map((o) => ({
    tid: o.tid, x: o.sx / o.n, y: o.sy / o.n, rx: o.rx / o.n, ry: o.ry / o.n, share: o.n / frames,
  }));
  const res = { players, gk: null, lines: [], formation: '', metrics: null };
  if (players.length < 5) return res;
  const dir = attacksRight ? 1 : -1;
  const depth = (p) => dir * p.x + d.L / 2; // metros desde su propia línea de fondo
  players.sort((a, b) => depth(a) - depth(b));
  let out = players;
  if (depth(players[0]) <= SHAPE.gkDepth && depth(players[1]) - depth(players[0]) >= SHAPE.gkGap) {
    res.gk = players[0];
    out = players.slice(1);
  }
  const vals = out.map(depth);
  let best = splitLines(vals, Math.min(3, out.length));
  if (out.length >= 7) {
    const four = splitLines(vals, 4);
    const means = four.groups.map((g) => meanOf(g.map((i) => vals[i])));
    const minGap = Math.min(...means.slice(1).map((m, i) => m - means[i]));
    if (four.sse < 0.55 * best.sse && minGap >= 5) best = four; // 4 líneas solo si separan claramente mejor
  }
  res.lines = best.groups.map((g) => g.map((i) => out[i]).sort((a, b) => a.y - b.y));
  res.formation = res.lines.map((l) => l.length).join('-');
  const lineDepth = res.lines.map((l) => meanOf(l.map(depth)));
  const ys = out.map((p) => p.y);
  res.metrics = {
    block: lineDepth[0],
    length: lineDepth[lineDepth.length - 1] - lineDepth[0],
    width: Math.max(...ys) - Math.min(...ys),
    gaps: lineDepth.slice(1).map((m, i) => m - lineDepth[i]),
    area: shapeOf(out.map((p) => [p.x, p.y]))?.area ?? null,
    lineX: lineDepth.map((m) => dir * (m - d.L / 2)), // en coordenadas de la cancha (nuestro ataque →)
  };
  return res;
}

/**
 * Estructura media de ambos equipos en unos tramos de fotogramas [f0, f1].
 * phase: 'all' | 'att' (nuestro equipo con el balón) | 'def' (el rival con el balón).
 */
function structureOf(d, ranges, { phase = 'all' } = {}) {
  const ours = ourRole();
  const ph = phase === 'all' ? null : phaseOf(d);
  const want = phase === 'att' ? ours : phase === 'def' ? 1 - ours : null;
  let total = 0;
  for (const [a, b] of ranges) total += Math.max(0, Math.min(d.n - 1, b) - Math.max(0, a) + 1);
  const step = Math.max(1, Math.round(d.fps / SHAPE.sampleHz), Math.ceil(total / SHAPE.maxSamples));
  const acc = new Map();
  let frames = 0;
  for (const [a, b] of ranges) {
    for (let f = Math.max(0, a); f <= Math.min(d.n - 1, b); f += step) {
      if (!d.usable[f] || (want != null && ph[f] !== want)) continue;
      const sg = teamSign(d, f, ours) ?? 1;
      frames++;
      for (let r = d.fStart[f]; r < d.fStart[f + 1]; r++) {
        const role = d.role[r];
        if (role > R_AWAY || !d.obs[r]) continue;
        let o = acc.get(d.tid[r]);
        if (!o) { o = { tid: d.tid[r], role, n: 0, sx: 0, sy: 0, rx: 0, ry: 0 }; acc.set(d.tid[r], o); }
        o.n++;
        o.sx += sg * d.x[r]; o.sy += sg * d.y[r];
        o.rx += d.x[r]; o.ry += d.y[r];
      }
    }
  }
  const all = [...acc.values()];
  const teams = [R_HOME, R_AWAY].map((role) => teamLines(d, all.filter((o) => o.role === role), frames, role === ours));
  return { frames, seconds: (frames * step) / d.fps, teams };
}

/**
 * Dibuja las líneas de un equipo (y, si se pide, sus posiciones medias con dorsal).
 * raw: coordenadas reales de la cancha (vista En vivo); si no, nuestro equipo ataca →.
 */
function drawStructure(ctx, tm, colour, X, Y, s, { raw = false, nodes = true, label = true } = {}) {
  if (!tm.lines.length) return;
  const px = (p) => X(raw ? p.rx : p.x);
  const py = (p) => Y(raw ? p.ry : p.y);
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const line of tm.lines) {
    const pts = [...line].sort((a, b) => (raw ? a.ry - b.ry : a.y - b.y));
    if (pts.length > 1) {
      ctx.beginPath();
      pts.forEach((p, i) => (i ? ctx.lineTo(px(p), py(p)) : ctx.moveTo(px(p), py(p))));
      ctx.strokeStyle = 'rgba(0,0,0,.45)';
      ctx.lineWidth = Math.max(4, 0.8 * s);
      ctx.stroke();
      ctx.strokeStyle = colour;
      ctx.lineWidth = Math.max(2, 0.45 * s);
      ctx.stroke();
    }
  }
  if (nodes) {
    const rad = Math.max(5, 1.3 * s);
    ctx.font = `600 ${Math.max(9, Math.round(rad * 0.95))}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const dot = (p, hollow) => {
      ctx.beginPath();
      ctx.arc(px(p), py(p), rad, 0, Math.PI * 2);
      ctx.fillStyle = hollow ? 'rgba(12,20,36,.85)' : colour;
      ctx.fill();
      ctx.strokeStyle = hollow ? colour : 'rgba(255,255,255,.9)';
      ctx.lineWidth = hollow ? 2 : 1.2;
      ctx.stroke();
      const lab = trk.data && jerseyOf(trk.data, p.tid);
      if (lab) { ctx.fillStyle = '#fff'; ctx.fillText(lab, px(p), py(p) + 0.5); }
    };
    for (const line of tm.lines) for (const p of line) dot(p, false);
    if (tm.gk) dot(tm.gk, true);
    ctx.textBaseline = 'alphabetic';
  }
  if (label && tm.formation) {
    // formación sobre el bloque, arriba de la cancha
    const all = tm.lines.flat();
    const cx = meanOf(all.map(px));
    const top = Math.min(...all.map(py)) - Math.max(10, 2.2 * s);
    ctx.font = `700 ${Math.max(11, Math.round(1.8 * s))}px Bahnschrift, "Segoe UI", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    const w = ctx.measureText(tm.formation).width + 12;
    const h = Math.max(16, 2.6 * s);
    ctx.fillStyle = 'rgba(12,20,36,.82)';
    roundRectPath(ctx, cx - w / 2, top - h + 4, w, h, 4);
    ctx.fill();
    ctx.fillStyle = colour;
    ctx.fillText(tm.formation, cx, top);
  }
  ctx.restore();
}

function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Tramos de fotogramas para la vista Estructura según el selector "Tramo". */
function shapeRanges(d) {
  const off = cfg()?.offset ?? d.videoStart;
  const toF = (t) => Math.round((t - off) * d.fps);
  if (shp.range === 'match') return { ranges: [[0, d.n - 1]], label: 'todo el partido' };
  if (shp.range === 'event') {
    const ev = selectedEvent();
    if (!ev) return { ranges: [], label: '', empty: 'Selecciona un evento (en la lista, la línea de tiempo o la barra del video).' };
    return { ranges: [[toF(ev.start), toF(ev.end)]], label: `${cat(ev.catId)?.name || 'evento'} ${fmt(ev.start)}–${fmt(ev.end)}` };
  }
  if (shp.range === 'filtered') {
    const evs = filteredEvents();
    if (!evs.length) return { ranges: [], label: '', empty: 'No hay eventos con el filtro actual.' };
    return { ranges: evs.map((ev) => [toF(ev.start), toF(ev.end)]), label: `${evs.length} evento${evs.length === 1 ? '' : 's'} (${filterName()})` };
  }
  if (shp.range === 'segment') {
    if (!evo.sel) return { ranges: [], label: '', empty: 'Haz clic en un tramo de la gráfica de evolución.' };
    return { ranges: [[evo.sel.a, evo.sel.b]], label: `los minutos ${evo.sel.label}` };
  }
  const t = trackingTime();
  if (t == null) return { ranges: [], label: '', empty: 'Sin datos en este instante.' };
  const f = Math.round(t * d.fps);
  const w = Math.round(SHAPE.windowS * d.fps);
  return { ranges: [[f - w, f + w]], label: `alrededor de ${fmt(hasVideo() ? video.currentTime : t)} (±${SHAPE.windowS} s)` };
}

/** Vista Tracking › Estructura. Solo recalcula si cambió el tramo, la fase o el instante. */
function renderShape(force) {
  const d = trk.data;
  const cv = $('#shapeCanvas');
  if (!d || state.ws !== 'track' || state.trackView !== 'shape' || !cv.clientWidth) { shp.lastKey = ''; return; }
  const f = currentFrame();
  const bucket = shp.range === 'window' ? Math.round((f ?? -1) / Math.max(1, d.fps / 2)) : '';
  const key = [shp.range, shp.phase, shp.rival, bucket, cv.clientWidth, state.selectedId, JSON.stringify(state.filters), JSON.stringify(cfg()),
    shp.range === 'filtered' ? state.project.events.length : '', evo.sel?.a, evo.sel?.b].join('|');
  renderEvolution(force);
  if (!force && key === shp.lastKey) return;
  shp.lastKey = key;

  const cssW = cv.clientWidth;
  const cssH = Math.round((cssW * (d.W + 4)) / (d.L + 4));
  const dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(cssW * dpr) || cv.height !== Math.round(cssH * dpr)) {
    cv.width = Math.round(cssW * dpr);
    cv.height = Math.round(cssH * dpr);
    cv.style.height = `${cssH}px`;
  }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  const s = cssW / (d.L + 4);
  const X = (x) => (x + d.L / 2 + 2) * s;
  const Y = (y) => (y + d.W / 2 + 2) * s;
  drawPitch(ctx, d, X, Y, s);

  const ours = ourRole();
  const colours = [d.home.colour, d.away.colour];
  const names = [d.home.name, d.away.name];
  const { ranges, label, empty } = shapeRanges(d);
  const msg = (text) => {
    ctx.fillStyle = 'rgba(12,20,36,.6)';
    ctx.fillRect(0, 0, cssW, cssH);
    ctx.fillStyle = '#fff';
    ctx.font = '13px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(text, cssW / 2, cssH / 2);
    ctx.textAlign = 'left';
  };
  if (empty) { msg(empty); $('#shapeStats').innerHTML = ''; return; }
  const st = structureOf(d, ranges, { phase: shp.phase });
  const order = shp.rival ? [1 - ours, ours] : [ours]; // el nuestro encima
  const usableTeams = order.filter((t) => st.teams[t].lines.length);
  if (!st.frames || !usableTeams.length) {
    msg(st.frames ? 'Pocas jugadoras visibles en este tramo' : 'Sin instantes en cámara para esta fase');
    $('#shapeStats').innerHTML = `<p class="muted small">Tramo: ${esc(label)}. Prueba con otro tramo o con "Todo".</p>`;
    return;
  }
  // líneas de referencia de nuestro equipo (altura de cada línea)
  const om = st.teams[ours].metrics;
  if (om) {
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = hexA(colours[ours], 0.45);
    ctx.lineWidth = 1;
    for (const lx of om.lineX) { ctx.beginPath(); ctx.moveTo(X(lx), Y(-d.W / 2)); ctx.lineTo(X(lx), Y(d.W / 2)); ctx.stroke(); }
    ctx.setLineDash([]);
    // distancia entre líneas, abajo
    ctx.font = `600 ${Math.max(10, Math.round(1.3 * s))}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(255,255,255,.85)';
    om.gaps.forEach((g, i) => ctx.fillText(`${Math.round(g)} m`, X((om.lineX[i] + om.lineX[i + 1]) / 2), Y(d.W / 2) - 6));
    ctx.restore();
  }
  for (const t of order) {
    const tm = st.teams[t];
    if (!tm.lines.length) continue;
    const hull = shapeOf(tm.lines.flat().map((p) => [p.x, p.y]))?.hull;
    if (hull?.length) {
      ctx.beginPath();
      hull.forEach((q, i) => (i ? ctx.lineTo(X(q[0]), Y(q[1])) : ctx.moveTo(X(q[0]), Y(q[1]))));
      ctx.closePath();
      ctx.fillStyle = hexA(colours[t], t === ours ? 0.14 : 0.08);
      ctx.fill();
    }
    drawStructure(ctx, tm, colours[t], X, Y, s, { nodes: true });
  }
  ctx.fillStyle = 'rgba(255,255,255,.75)';
  ctx.font = '11px system-ui, sans-serif';
  ctx.fillText(`${names[ours]} ataca →`, 6, cssH - 6);

  // Tabla
  const m = (v) => (v == null ? '—' : `${Math.round(v)} m`);
  const cols = order.slice().reverse(); // nuestro equipo primero
  const cell = (fn) => cols.map((t) => `<td>${st.teams[t].metrics ? fn(st.teams[t]) : '—'}</td>`).join('');
  const blockWord = (b) => (b < 30 ? 'bajo' : b < 45 ? 'medio' : 'alto');
  const phaseTxt = { all: 'con y sin balón', att: `${names[ours]} con el balón`, def: `${names[ours]} sin el balón` }[shp.phase];
  let h = `<table class="trk-table"><thead><tr><th></th>${cols.map((t) => `<th><span class="ev-dot" style="--c:${colours[t]}"></span>${esc(names[t])}</th>`).join('')}</tr></thead><tbody>`;
  h += `<tr><th>Formación</th>${cell((tm) => `<b class="formation">${tm.formation}</b>${tm.gk ? '' : ' <span class="muted" title="No se identificó a la arquera">*</span>'}`)}</tr>`;
  h += `<tr><th title="Distancia de la línea más retrasada (sin arquera) a su propia portería">Altura del bloque</th>${cell((tm) => `${m(tm.metrics.block)} · ${blockWord(tm.metrics.block)}`)}</tr>`;
  h += `<tr><th title="De la línea más retrasada a la más adelantada">Largo</th>${cell((tm) => m(tm.metrics.length))}</tr>`;
  h += `<tr><th title="De banda a banda, entre las jugadoras más abiertas">Ancho</th>${cell((tm) => m(tm.metrics.width))}</tr>`;
  h += `<tr><th title="Distancia entre líneas consecutivas, de atrás hacia adelante">Entre líneas</th>${cell((tm) => tm.metrics.gaps.map((g) => Math.round(g)).join(' · ') + ' m')}</tr>`;
  h += `<tr><th title="Superficie que ocupan las jugadoras de campo">Área</th>${cell((tm) => (tm.metrics.area == null ? '—' : `${Math.round(tm.metrics.area)} m²`))}</tr>`;
  h += '</tbody></table>';
  h += `<p class="muted small">Posiciones medias de ${esc(label)} · ${esc(phaseTxt)} · ${Math.round(st.seconds)} s en cámara.`
    + `${d.dirSource === 'desconocida' ? ' <b>Dirección de ataque desconocida:</b> la orientación puede salir invertida.' : ''}`
    + ' La formación se deduce agrupando a las jugadoras por profundidad; en tramos cortos o con muchas jugadoras fuera de cámara es orientativa.</p>';
  $('#shapeStats').innerHTML = h;
}

/* ============================================================
 * Evolución en el partido: la estructura de cada equipo tramo a tramo
 *
 * Se parte cada periodo en tramos de 3, 5 o 10 minutos y en cada uno se calcula lo
 * mismo que en la vista Estructura (structureOf). La gráfica muestra una medida a lo
 * largo del partido y, debajo, la formación de cada equipo con los cambios marcados.
 * Clic en un tramo: el video salta a ese minuto y la cancha de arriba lo muestra.
 * ============================================================ */
Object.assign(settings, {
  evoMetric: settings.evoMetric ?? 'block',
  evoSize: settings.evoSize ?? 5,
});

const EVO = {
  minLowS: 30,       // un tramo con menos de 30 s en cámara (o < 15 % de su duración) es "pocos datos"
  minLowShare: 0.15,
  chartH: 120,
  stripH: 18,
};
const EVO_METRICS = {
  block: { name: 'Altura del bloque', unit: 'm', get: (m) => m.block },
  length: { name: 'Largo', unit: 'm', get: (m) => m.length },
  width: { name: 'Ancho', unit: 'm', get: (m) => m.width },
  gap: { name: 'Distancia entre líneas', unit: 'm', get: (m) => (m.gaps.length ? meanOf(m.gaps) : null) },
  area: { name: 'Área', unit: 'm²', get: (m) => m.area },
};

const evo = { dataKey: '', drawKey: '', runs: [], segs: [], hover: -1, sel: null, geo: null };

/** Periodos del tracking como tramos seguidos de fotogramas, con su minuto de inicio (0', 45', 90', 105'). */
function evoPeriods(d) {
  const runs = [];
  if (d.period) {
    let a = 0;
    for (let f = 1; f <= d.n; f++) {
      if (f === d.n || d.period[f] !== d.period[a]) { runs.push({ p: d.period[a], a, b: f - 1 }); a = f; }
    }
  } else runs.push({ p: 0, a: 0, b: d.n - 1 });
  let out = runs.filter((r) => r.b - r.a + 1 >= d.fps);
  if (out.some((r) => r.p > 0)) out = out.filter((r) => r.p > 0);
  const split = out.length > 1;
  const BASE = [0, 45, 90, 105];
  const NOMINAL = [45, 45, 15, 15];
  return out.map((r, i) => ({ ...r, base: split ? BASE[Math.min(i, 3)] : 0, nominal: split ? NOMINAL[Math.min(i, 3)] : Infinity }));
}

/** Minuto de juego de un fotograma dentro de su periodo: 12', 45+2'… */
function evoClock(run, f, fps) {
  const el = (f - run.a) / fps / 60;
  if (el > run.nominal + 0.5) return `${run.base + run.nominal}+${Math.round(el - run.nominal)}'`;
  return `${Math.round(run.base + Math.min(el, run.nominal))}'`;
}

/** Estructura de ambos equipos en cada tramo de sizeMin minutos. */
function evoCompute(d, sizeMin, phase) {
  const runs = evoPeriods(d);
  const len = Math.max(1, Math.round(sizeMin * 60 * d.fps));
  const segs = [];
  runs.forEach((run, ri) => {
    const bounds = [];
    for (let a = run.a; a <= run.b; a += len) bounds.push([a, Math.min(run.b, a + len - 1)]);
    // el último trozo, si es muy corto, se une al anterior
    if (bounds.length > 1 && bounds[bounds.length - 1][1] - bounds[bounds.length - 1][0] + 1 < len / 2) {
      bounds[bounds.length - 2][1] = bounds.pop()[1];
    }
    for (const [a, b] of bounds) {
      const st = structureOf(d, [[a, b]], { phase });
      const dur = (b - a + 1) / d.fps;
      segs.push({
        a, b, run: ri, dur,
        seconds: st.seconds,
        low: st.seconds < Math.max(EVO.minLowS, EVO.minLowShare * dur),
        label: `${evoClock(run, a, d.fps)}–${evoClock(run, b + 1, d.fps)}`,
        teams: st.teams.map((tm) => (tm.metrics ? { formation: tm.formation, gk: !!tm.gk, metrics: tm.metrics } : null)),
      });
    }
  });
  return { runs, segs };
}

/** Selecciona un tramo: el video salta a su inicio y la cancha de arriba muestra su estructura. */
function evoSelect(i) {
  const d = trk.data;
  const sg = evo.segs[i];
  if (!d || !sg) return;
  evo.sel = { a: sg.a, b: sg.b, label: sg.label };
  shp.range = 'segment';
  const opt = $('#shapeRange option[value="segment"]');
  opt.hidden = false;
  $('#shapeRange').value = 'segment';
  const t = sg.a / d.fps;
  if (hasVideo()) seekTo(t + (cfg()?.offset ?? d.videoStart));
  else { trk.scrubT = t; $('#trackScrub').value = String(t); renderTracking(true); }
  renderShape(true);
}

function evoSegAt(clientX) {
  const g = evo.geo;
  if (!g) return -1;
  const x = clientX - $('#evoCanvas').getBoundingClientRect().left;
  return evo.segs.findIndex((sg) => x >= sg.x0 && x < sg.x1);
}

/** Texto bajo la gráfica: el tramo señalado (o el elegido) con las medidas de cada equipo. */
function evoInfo(d, order) {
  const sg = evo.segs[evo.hover] ?? evo.segs.find((s) => evo.sel && s.a === evo.sel.a && s.b === evo.sel.b);
  const el = $('#evoInfo');
  if (!sg) {
    el.innerHTML = 'Pasa el ratón por un tramo para ver sus medidas. Con un clic, el video salta a ese minuto y la cancha de arriba muestra ese tramo.'
      + (evo.segs.some((s) => s.low) ? ' Punteado o hueco = pocos datos en cámara.' : '');
    return;
  }
  const m = (v, u = 'm') => (v == null ? '—' : `${Math.round(v)} ${u}`);
  const blockWord = (b) => (b < 30 ? 'bajo' : b < 45 ? 'medio' : 'alto');
  const names = [d.home.name, d.away.name];
  const colours = [d.home.colour, d.away.colour];
  let h = `<b>${esc(sg.label)}</b> · ${Math.round(sg.seconds)} s en cámara${sg.low ? ' · <b>pocos datos</b>, tómalo como orientativo' : ''}`;
  for (const t of order) {
    const tm = sg.teams[t];
    h += `<br><span class="ev-dot" style="--c:${colours[t]}"></span>${esc(names[t])}: `;
    if (!tm) { h += 'sin jugadoras suficientes en cámara'; continue; }
    const k = tm.metrics;
    h += `<b class="formation">${tm.formation}</b> · bloque ${m(k.block)} (${blockWord(k.block)}) · largo ${m(k.length)} · ancho ${m(k.width)}`
      + ` · entre líneas ${k.gaps.map((g) => Math.round(g)).join('/')} m · área ${m(k.area, 'm²')}`;
  }
  el.innerHTML = h;
}

/** Gráfica de la evolución. Solo recalcula los tramos si cambió la fase, el tamaño o la sincronización. */
function renderEvolution(force) {
  const d = trk.data;
  const cv = $('#evoCanvas');
  if (!d || state.ws !== 'track' || state.trackView !== 'shape' || !cv.clientWidth) { evo.drawKey = ''; return; }
  const size = Number(settings.evoSize) || 5;
  const dataKey = [d.key, shp.phase, size, JSON.stringify(cfg())].join('|');
  if (dataKey !== evo.dataKey) {
    if (evo.dataKey.split('|')[0] !== d.key) evo.sel = null; // otro tracking: el tramo elegido ya no vale
    Object.assign(evo, evoCompute(d, size, shp.phase));
    evo.dataKey = dataKey;
    evo.hover = -1;
  }
  const f = currentFrame();
  const metric = EVO_METRICS[settings.evoMetric] ? settings.evoMetric : 'block';
  const drawKey = [dataKey, metric, shp.rival, cv.clientWidth, evo.hover, evo.sel?.a, evo.sel?.b, f == null ? -1 : Math.round(f / d.fps)].join('|');
  if (!force && drawKey === evo.drawKey) return;
  evo.drawKey = drawKey;

  const ours = ourRole();
  const order = shp.rival ? [ours, 1 - ours] : [ours];
  const colours = [d.home.colour, d.away.colour];
  const M = EVO_METRICS[metric];
  const padL = 34;
  const padR = 8;
  const padT = 8;
  const axisH = 18;
  const cssW = cv.clientWidth;
  const stripTop = padT + EVO.chartH + axisH;
  const cssH = stripTop + order.length * (EVO.stripH + 3) + 2;
  const dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(cssW * dpr) || cv.height !== Math.round(cssH * dpr)) {
    cv.width = Math.round(cssW * dpr);
    cv.height = Math.round(cssH * dpr);
    cv.style.height = `${cssH}px`;
  }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  const css = getComputedStyle(document.documentElement);
  const C = {
    cyan: css.getPropertyValue('--tq-cyan').trim() || '#36C5E8',
    text: css.getPropertyValue('--text').trim() || '#F2F5F7',
    muted: css.getPropertyValue('--muted').trim() || '#8ea2bf',
    line: css.getPropertyValue('--line').trim() || '#223a5f',
  };
  const fData = `600 10px ${css.getPropertyValue('--font-data').trim() || 'monospace'}`;

  if (!evo.segs.length) {
    ctx.fillStyle = C.muted;
    ctx.font = '12px system-ui, sans-serif';
    ctx.fillText('El tracking es demasiado corto para dividirlo en tramos.', padL, padT + 20);
    evo.geo = null;
    $('#evoInfo').textContent = '';
    return;
  }

  // Eje X: cada periodo ocupa su duración, con un hueco entre periodos
  const gapPx = 10;
  const plotW = cssW - padL - padR - gapPx * (evo.runs.length - 1);
  const totalF = evo.runs.reduce((s, r) => s + (r.b - r.a + 1), 0);
  const pxF = plotW / totalF;
  let x = padL;
  for (const r of evo.runs) { r.x0 = x; r.x1 = x + (r.b - r.a + 1) * pxF; x = r.x1 + gapPx; }
  const xOf = (fr) => {
    const r = evo.runs.find((q) => fr >= q.a && fr <= q.b);
    return r ? r.x0 + (fr - r.a) * pxF : null;
  };
  for (const sg of evo.segs) {
    const r = evo.runs[sg.run];
    sg.x0 = r.x0 + (sg.a - r.a) * pxF;
    sg.x1 = r.x0 + (sg.b + 1 - r.a) * pxF;
    sg.xc = (sg.x0 + sg.x1) / 2;
  }
  evo.geo = { padL, cssW };

  // Eje Y: escala redonda que abarca los valores de los equipos que se ven
  const vals = [];
  for (const sg of evo.segs) for (const t of order) { const v = sg.teams[t] && M.get(sg.teams[t].metrics); if (v != null) vals.push(v); }
  const stepY = metric === 'area' ? 200 : 5;
  let lo = vals.length ? Math.min(...vals) : 0;
  let hi = vals.length ? Math.max(...vals) : 50;
  const pad = Math.max(stepY, (hi - lo) * 0.12);
  lo = Math.max(0, Math.floor((lo - pad) / stepY) * stepY);
  hi = Math.ceil((hi + pad) / stepY) * stepY;
  const yOf = (v) => padT + EVO.chartH - ((v - lo) / (hi - lo)) * EVO.chartH;

  // Fondo: tramo elegido y tramo señalado
  for (const [i, sg] of evo.segs.entries()) {
    const isSel = evo.sel && sg.a === evo.sel.a && sg.b === evo.sel.b;
    if (isSel) { ctx.fillStyle = hexA(C.cyan, 0.16); ctx.fillRect(sg.x0, padT, sg.x1 - sg.x0, cssH - padT); }
    else if (i === evo.hover) { ctx.fillStyle = 'rgba(255,255,255,.06)'; ctx.fillRect(sg.x0, padT, sg.x1 - sg.x0, cssH - padT); }
  }

  // Rejilla horizontal y valores del eje Y
  ctx.font = fData;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  const nTicks = 4;
  const tickStep = Math.max(stepY, Math.ceil((hi - lo) / nTicks / stepY) * stepY);
  for (let v = lo; v <= hi + 1e-6; v += tickStep) {
    const y = yOf(v);
    ctx.strokeStyle = C.line;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(padL, Math.round(y) + 0.5); ctx.lineTo(cssW - padR, Math.round(y) + 0.5); ctx.stroke();
    ctx.fillStyle = C.muted;
    ctx.fillText(String(Math.round(v)), padL - 5, y);
  }
  ctx.textAlign = 'left';
  ctx.fillText(M.unit, 2, padT + 2);

  // Altura del bloque: zonas bajo / medio / alto
  if (metric === 'block') {
    ctx.save();
    ctx.setLineDash([3, 4]);
    ctx.strokeStyle = hexA(C.text, 0.25);
    for (const b of [30, 45]) {
      if (b <= lo || b >= hi) continue;
      ctx.beginPath(); ctx.moveTo(padL, yOf(b)); ctx.lineTo(cssW - padR, yOf(b)); ctx.stroke();
    }
    ctx.restore();
    ctx.textAlign = 'right';
    ctx.fillStyle = hexA(C.text, 0.4);
    ctx.font = `600 9px ${css.getPropertyValue('--font-display').trim() || 'sans-serif'}`;
    for (const [name, z0, z1] of [['BAJO', lo, 30], ['MEDIO', 30, 45], ['ALTO', 45, hi]]) {
      const a = Math.max(lo, z0);
      const b = Math.min(hi, z1);
      if (yOf(a) - yOf(b) < 14) continue;
      ctx.fillText(name, cssW - padR - 3, yOf(b) + 8);
    }
    ctx.font = fData;
  }

  // Eje X: minutos de juego cada 15'
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillStyle = C.muted;
  for (const r of evo.runs) {
    const durMin = (r.b - r.a + 1) / d.fps / 60;
    const lim = Math.min(durMin, r.nominal);
    for (let k = 0; k <= lim + 1e-6; k += 15) {
      const fx = r.x0 + (k * 60 * d.fps) * pxF;
      if (k > 0 && r.x1 - fx < 14) continue;
      ctx.fillText(`${Math.round(r.base + k)}'`, Math.max(padL + 6, fx), padT + EVO.chartH + 4);
      ctx.strokeStyle = C.line;
      ctx.beginPath(); ctx.moveTo(fx + 0.5, padT + EVO.chartH); ctx.lineTo(fx + 0.5, padT + EVO.chartH + 3); ctx.stroke();
    }
  }

  // Líneas de cada equipo (rival primero, el nuestro encima)
  for (const t of [...order].reverse()) {
    const pts = evo.segs.map((sg) => {
      const v = sg.teams[t] && M.get(sg.teams[t].metrics);
      return v == null ? null : { x: sg.xc, y: yOf(v), low: sg.low, run: sg.run };
    });
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = colours[t];
    ctx.lineWidth = t === ours ? 2.4 : 1.6;
    ctx.globalAlpha = t === ours ? 1 : 0.8;
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i - 1];
      const q = pts[i];
      if (!p || !q || p.run !== q.run) continue; // no se une a través del descanso ni de huecos
      ctx.setLineDash(p.low || q.low ? [3, 4] : []);
      ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke();
    }
    ctx.setLineDash([]);
    for (const p of pts) {
      if (!p) continue;
      ctx.beginPath();
      ctx.arc(p.x, p.y, t === ours ? 3.2 : 2.6, 0, Math.PI * 2);
      ctx.fillStyle = p.low ? '#0C1424' : colours[t];
      ctx.fill();
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }
    ctx.restore();
  }

  // Franjas de formación: tramos seguidos con el mismo dibujo se unen; un cambio se marca en cian
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.font = `700 11px ${css.getPropertyValue('--font-display').trim() || 'sans-serif'}`;
  order.forEach((t, row) => {
    const y0 = stripTop + row * (EVO.stripH + 3);
    ctx.fillStyle = colours[t];
    ctx.fillRect(padL - 12, y0 + EVO.stripH / 2 - 4, 8, 8);
    const groups = [];
    for (const sg of evo.segs) {
      const fm = sg.teams[t]?.formation || '';
      const g = groups[groups.length - 1];
      if (g && g.fm === fm && g.run === sg.run) { g.x1 = sg.x1; g.low = g.low && sg.low; } else groups.push({ fm, run: sg.run, x0: sg.x0, x1: sg.x1, low: sg.low });
    }
    groups.forEach((g, i) => {
      if (!g.fm) return;
      ctx.fillStyle = hexA(colours[t], g.low ? 0.1 : 0.26);
      ctx.fillRect(g.x0 + 1, y0, g.x1 - g.x0 - 2, EVO.stripH);
      const prev = groups[i - 1];
      if (prev && prev.fm && prev.run === g.run) { ctx.fillStyle = C.cyan; ctx.fillRect(g.x0 - 1, y0 - 1, 3, EVO.stripH + 2); }
      const w = ctx.measureText(g.fm).width;
      if (w + 6 <= g.x1 - g.x0) {
        ctx.fillStyle = g.low ? hexA(C.text, 0.5) : C.text;
        ctx.fillText(g.fm, (g.x0 + g.x1) / 2, y0 + EVO.stripH / 2 + 0.5);
      }
    });
  });

  // Instante actual del video
  const cx = f == null ? null : xOf(f);
  if (cx != null) {
    ctx.strokeStyle = C.cyan;
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(cx, padT); ctx.lineTo(cx, cssH - 2); ctx.stroke();
    ctx.fillStyle = C.cyan;
    ctx.beginPath(); ctx.moveTo(cx - 4, padT - 4); ctx.lineTo(cx + 4, padT - 4); ctx.lineTo(cx, padT + 2); ctx.closePath(); ctx.fill();
  }
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  evoInfo(d, order);
}

/** Llamado por setTrackView al cambiar de vista. */
function trackingViewShown(view) {
  if (view === 'live') renderTracking(true);
  if (view === 'shape') renderShape(true);
}

/* ============================================================
 * Dibujo de la cancha 2D
 * ============================================================ */
const cv2d = () => $('#trackCanvas');

function drawPitch(ctx, d, X, Y, s) {
  ctx.fillStyle = '#1f5130';
  ctx.fillRect(X(-d.L / 2) - 2 * s, Y(-d.W / 2) - 2 * s, d.L * s + 4 * s, d.W * s + 4 * s);
  for (let i = 1; i < 10; i += 2) {
    ctx.fillStyle = 'rgba(255,255,255,.035)';
    ctx.fillRect(X(-d.L / 2 + (i * d.L) / 10), Y(-d.W / 2), (d.L / 10) * s, d.W * s);
  }
  ctx.strokeStyle = 'rgba(255,255,255,.75)';
  ctx.lineWidth = Math.max(1, 0.3 * s);
  const rect = (x, y, w, h) => ctx.strokeRect(X(x), Y(y), w * s, h * s);
  rect(-d.L / 2, -d.W / 2, d.L, d.W);
  ctx.beginPath(); ctx.moveTo(X(0), Y(-d.W / 2)); ctx.lineTo(X(0), Y(d.W / 2)); ctx.stroke();
  ctx.beginPath(); ctx.arc(X(0), Y(0), 9.15 * s, 0, Math.PI * 2); ctx.stroke();
  for (const side of [-1, 1]) {
    const gx = side * d.L / 2;
    rect(side < 0 ? gx : gx - 16.5, -20.16, 16.5, 40.32);
    rect(side < 0 ? gx : gx - 5.5, -9.16, 5.5, 18.32);
    const a = Math.acos(5.5 / 9.15);
    ctx.beginPath();
    if (side < 0) ctx.arc(X(gx + 11), Y(0), 9.15 * s, -a, a);
    else ctx.arc(X(gx - 11), Y(0), 9.15 * s, Math.PI - a, Math.PI + a);
    ctx.stroke();
  }
}

function hexA(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
}

function renderTracking(force) {
  const d = trk.data;
  if (!d) return;
  const f = currentFrame();
  const cv = cv2d();
  const cssW = cv.clientWidth;
  if (!cssW) { trk.lastKey = ''; return; } // vista oculta: se dibuja al mostrarla
  const key = `${f}|${cssW}|${trk.selected}|${JSON.stringify(cfg())}|${settings.trkLabels}${settings.trkShape}${settings.trkStruct}${settings.trkLine}${settings.trkControl}${settings.trkTrails}`;
  if (!force && key === trk.lastKey) return;
  trk.lastKey = key;

  const cssH = Math.round((cssW * (d.W + 4)) / (d.L + 4));
  const dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(cssW * dpr) || cv.height !== Math.round(cssH * dpr)) {
    cv.width = Math.round(cssW * dpr);
    cv.height = Math.round(cssH * dpr);
    cv.style.height = `${cssH}px`;
  }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  const s = cssW / (d.L + 4);
  const X = (x) => (x + d.L / 2 + 2) * s;
  const Y = (y) => (y + d.W / 2 + 2) * s;
  trk.geo = { s, X, Y };
  drawPitch(ctx, d, X, Y, s);

  const stats = $('#trackStats');
  if (f == null) {
    ctx.fillStyle = 'rgba(255,255,255,.8)';
    ctx.font = '13px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Fuera del rango del tracking (revisa el desfase)', cssW / 2, cssH / 2);
    ctx.textAlign = 'left';
    stats.innerHTML = '<p class="muted small">Sin datos en este instante.</p>';
    return;
  }
  const usable = d.usable[f];
  const home = teamPoints(d, f, R_HOME);
  const away = teamPoints(d, f, R_AWAY);
  const colours = [d.home.colour, d.away.colour];

  // Control de espacios
  let control = null;
  if (settings.trkControl && usable) {
    control = spaceControl(d, f, home, away);
    if (control) {
      const img = new ImageData(control.nx, control.ny);
      const rgb = colours.map((c) => { const n = parseInt(c.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; });
      for (let k = 0; k < control.grid.length; k++) {
        const g = control.grid[k];
        if (g < 0) continue;
        img.data.set([...rgb[g], 70], k * 4);
      }
      const off = document.createElement('canvas');
      off.width = control.nx; off.height = control.ny;
      off.getContext('2d').putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(off, X(-d.L / 2), Y(-d.W / 2), d.L * s, d.W * s);
      ctx.imageSmoothingEnabled = true;
    }
  }

  // Forma y línea defensiva
  const shapes = [null, null];
  const lines = [null, null];
  [home, away].forEach((pts, team) => {
    if (!usable) return;
    const sign = teamSign(d, f, team);
    const p = keeperExcluded(d, pts, sign);
    shapes[team] = shapeOf(p);
    lines[team] = defensiveLine(d, f, p, sign);
    if (settings.trkShape && shapes[team]) {
      ctx.beginPath();
      shapes[team].hull.forEach((q, i) => (i ? ctx.lineTo(X(q[0]), Y(q[1])) : ctx.moveTo(X(q[0]), Y(q[1]))));
      ctx.closePath();
      ctx.fillStyle = hexA(colours[team], 0.13);
      ctx.fill();
      ctx.strokeStyle = hexA(colours[team], 0.7);
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    if (settings.trkLine && lines[team]) {
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = colours[team];
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(X(lines[team].x), Y(-d.W / 2));
      ctx.lineTo(X(lines[team].x), Y(d.W / 2));
      ctx.stroke();
      ctx.setLineDash([]);
    }
  });

  // Estructura: líneas del equipo con la posición media de ±2 s
  let struct = null;
  if (settings.trkStruct && usable) {
    const w = Math.round(SHAPE.liveWinS * d.fps);
    struct = structureOf(d, [[f - w, f + w]]);
    struct.teams.forEach((tm, team) => drawStructure(ctx, tm, colours[team], X, Y, s, { raw: true, nodes: false }));
  }

  // Estelas (2 s)
  if (settings.trkTrails) {
    const span = Math.round(2 * d.fps);
    for (let r = d.fStart[f]; r < d.fStart[f + 1]; r++) {
      if (d.role[r] > R_BALL || d.role[r] === 2) continue;
      const tid = d.tid[r];
      ctx.beginPath();
      let started = false;
      for (let g = Math.max(0, f - span); g <= f; g++) {
        const q = rowOf(d, g, tid);
        if (!okRow(d, q)) { started = false; continue; }
        if (!started) { ctx.moveTo(X(d.x[q]), Y(d.y[q])); started = true; } else ctx.lineTo(X(d.x[q]), Y(d.y[q]));
      }
      ctx.strokeStyle = d.role[r] === R_BALL ? 'rgba(255,255,255,.5)' : hexA(colours[d.role[r]], 0.55);
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  // Trayectoria de la jugadora seleccionada (últimos 5 s), aunque las estelas estén apagadas
  if (trk.selected != null) {
    ctx.beginPath();
    let started = false;
    for (let g = Math.max(0, f - Math.round(5 * d.fps)); g <= f; g++) {
      const q = rowOf(d, g, trk.selected);
      if (!okRow(d, q)) { started = false; continue; }
      if (!started) { ctx.moveTo(X(d.x[q]), Y(d.y[q])); started = true; } else ctx.lineTo(X(d.x[q]), Y(d.y[q]));
    }
    ctx.strokeStyle = 'rgba(54,197,232,.9)'; // Electric Cyan: trayectoria
    ctx.lineWidth = 2.5;
    ctx.setLineDash([5, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Jugadoras y balón
  const rad = Math.max(4, 1.1 * s);
  ctx.font = `600 ${Math.max(9, Math.round(rad * 1.05))}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let ball = null;
  for (let r = d.fStart[f]; r < d.fStart[f + 1]; r++) {
    const role = d.role[r];
    if (role === R_BALL) { ball = r; continue; }
    const px = X(d.x[r]);
    const py = Y(d.y[r]);
    const col = role <= R_AWAY ? colours[role] : role === 2 ? '#111111' : '#8b949e';
    ctx.globalAlpha = d.obs[r] ? 1 : 0.4;
    ctx.beginPath();
    ctx.arc(px, py, rad, 0, Math.PI * 2);
    if (d.obs[r]) { ctx.fillStyle = col; ctx.fill(); }
    ctx.strokeStyle = d.tid[r] === trk.selected ? '#ffe14d' : d.obs[r] ? 'rgba(255,255,255,.85)' : col;
    ctx.lineWidth = d.tid[r] === trk.selected ? 3 : 1.2;
    ctx.stroke();
    if (d.obs[r] && role <= R_AWAY && settings.trkLabels !== 'off') {
      let label = '';
      if (settings.trkLabels === 'num') label = String(d.jersey?.get(d.tid[r]) ?? d.tid[r]);
      else { const v = speedAt(d, f, d.tid[r]); label = v == null ? '' : String(Math.round(v * 3.6)); }
      if (label) {
        ctx.fillStyle = settings.trkLabels === 'speed' && Number(label) >= SPRINT_MPS * 3.6 ? '#ffb020' : '#fff';
        if (settings.trkLabels === 'speed') ctx.fillText(label, px, py - rad - 6);
        else ctx.fillText(label, px, py + 0.5);
      }
    }
    ctx.globalAlpha = 1;
  }
  if (ball != null) {
    ctx.globalAlpha = d.obs[ball] ? 1 : 0.35;
    ctx.beginPath();
    ctx.arc(X(d.x[ball]), Y(d.y[ball]), Math.max(3, 0.55 * s), 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  if (!usable) {
    ctx.fillStyle = 'rgba(0,0,0,.45)';
    ctx.fillRect(0, 0, cssW, cssH);
    ctx.fillStyle = '#fff';
    ctx.fillText('Cámara fuera de la cancha', cssW / 2, cssH / 2);
  }
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';

  // Dirección de ataque de nuestro equipo
  const team = cfg()?.team === 'away' ? R_AWAY : R_HOME;
  const sign = teamSign(d, f, team);
  ctx.fillStyle = 'rgba(255,255,255,.75)';
  ctx.font = '11px system-ui, sans-serif';
  ctx.fillText(sign == null ? 'Dirección de ataque desconocida' : `${(team ? d.away : d.home).name} ataca ${sign > 0 ? '→' : '←'}`, 6, cssH - 6);

  renderStats(d, f, shapes, lines, control, struct);
}

function renderStats(d, f, shapes, lines, control, struct) {
  const pc = [d.possCum[f * 2], d.possCum[f * 2 + 1]];
  const tot = pc[0] + pc[1];
  const pct = (i) => (tot ? `${Math.round((pc[i] / tot) * 100)}%` : '—');
  const m = (v, u = 'm') => (v == null ? '—' : `${v.toFixed(1)} ${u}`);
  const row = (label, a, b) => `<tr><th>${label}</th><td>${a}</td><td>${b}</td></tr>`;
  let h = `<table class="trk-table"><thead><tr><th></th>
    <th><span class="ev-dot" style="--c:${d.home.colour}"></span>${esc(d.home.name)}</th>
    <th><span class="ev-dot" style="--c:${d.away.colour}"></span>${esc(d.away.name)}</th></tr></thead><tbody>`;
  if (struct) h += row('Estructura', struct.teams[0].formation || '—', struct.teams[1].formation || '—');
  h += row('Posesión', pct(0), pct(1));
  h += row('Pases*', d.passCum[f * 2], d.passCum[f * 2 + 1]);
  h += row('Ancho', m(shapes[0]?.width), m(shapes[1]?.width));
  h += row('Largo', m(shapes[0]?.length), m(shapes[1]?.length));
  h += row('Área', shapes[0] ? `${Math.round(shapes[0].area)} m²` : '—', shapes[1] ? `${Math.round(shapes[1].area)} m²` : '—');
  h += row('Línea def.', m(lines[0]?.height), m(lines[1]?.height));
  if (control) h += row('Espacio', `${Math.round(control.share[0] * 100)}%`, `${Math.round(control.share[1] * 100)}%`);
  h += '</tbody></table>';

  if (trk.selected != null) {
    const r = rowOf(d, f, trk.selected);
    const v = speedAt(d, f, trk.selected);
    const name = d.jersey?.get(trk.selected) != null ? `#${d.jersey.get(trk.selected)}` : `ID ${trk.selected}`;
    h += `<div class="trk-sel"><b>${esc(name)}</b> · ${v == null ? '—' : `${Math.round(v * 3.6)} km/h`}`
      + ` · ${r >= 0 ? `${Math.round(d.cum[r])} m recorridos` : 'no visible'}</div>`;
  }
  h += `<p class="muted small">t = ${fmt(f / d.fps)} · fotograma ${f} · dirección ${d.dirSource}${cfg()?.flip ? ' (invertida)' : ''}<br>`
    + '* Pases y posesión son estimaciones por cercanía al balón. Solo se mide lo que está en cámara.</p>';
  $('#trackStats').innerHTML = h;
}

/* ============================================================
 * Interfaz
 * ============================================================ */
function trackingLoop() {
  renderTracking();
  renderShape(); // solo recalcula si cambió algo (en el tramo "instante actual", cada medio segundo)
  trk.raf = video.paused ? 0 : requestAnimationFrame(trackingLoop);
}

function syncTrackingUI() {
  const d = trk.data;
  $('#trackPanel').classList.toggle('hidden', !d);
  $('#trackEmpty').classList.toggle('hidden', !!d);
  $('#locFromTrack').classList.toggle('hidden', !d);
  $$('#ws-track .trk-nodata').forEach((x) => x.classList.toggle('hidden', !!d));
  for (const sel of ['#trackCanvas', '#tv-live .track-opts', '#tv-live .auto', '#trackStats', '#tv-shape .shape-controls', '#shapeCanvas', '#shapeStats', '#evoBox']) {
    $(sel).classList.toggle('hidden', !d);
  }
  if (!d) return;
  const c = cfg();
  $('#trackLabel').textContent = d.label;
  $('#trackTeam').innerHTML = `<option value="home">${esc(d.home.name)}</option><option value="away">${esc(d.away.name)}</option>`;
  $('#trackTeam').value = c.team;
  $('#trackOffset').value = c.offset;
  $('#trackFlip').checked = !!c.flip;
  $('#trackLabels').value = settings.trkLabels;
  for (const [id, k] of TRK_TOGGLES) $(`#${id}`).checked = !!settings[k];
  const scrub = $('#trackScrub');
  scrub.classList.toggle('hidden', hasVideo());
  scrub.max = String(Math.max(0, (d.n - 1) / d.fps));
  scrub.value = String(trk.scrubT);
  $('#trackSyncRow').classList.toggle('hidden', !hasVideo());
  syncInfo();
  // sin sincronizar todavía: la sección queda abierta para que se vea el paso
  if (hasVideo() && c.offset === d.videoStart) $('#trackSyncRow').open = true;
  renderTracking(true);
  renderShape(true);
}

function syncInfo() {
  const c = cfg();
  $('#trackSyncInfo').textContent = c ? `· el tracking empieza en el segundo ${round(c.offset, 2)} del video` : '';
}

async function trackingOpenFiles(files) {
  files = [...files].filter(isTrackingFile);
  if (!files.length) { toast('No hay archivos de tracking (match.json + frames.parquet, o CSV de Metrica)'); return; }
  toast('Leyendo tracking…');
  try {
    const hasPR = files.some((f) => /\.parquet$/i.test(f.name));
    const d = hasPR ? await loadPitchReplay(files) : await loadMetrica(files);
    trk.data = d;
    trk.selected = null;
    trk.scrubT = d.kickoff / d.fps;
    const prev = state.project.tracking;
    state.project.tracking = prev && prev.key === d.key
      ? prev
      : { key: d.key, label: d.label, offset: d.videoStart, team: 'home', flip: false };
    save();
    syncTrackingUI();
    renderAll();
    showTab('track');
    toast(`Tracking cargado: ${d.label}${d.dirSource === 'desconocida' ? ' (dirección de ataque desconocida)' : ''}`);
  } catch (err) {
    console.error(err);
    toast(`No se pudo leer el tracking: ${err.message}`);
  }
}

function closeTracking() {
  if (trk.detecting) trk.detecting.cancelled = true;
  trk.data = null;
  trk.selected = null;
  syncTrackingUI();
  renderAll();
}

/* Arrastrar una carpeta o archivos de tracking a la ventana */
function readEntry(entry, out) {
  return new Promise((resolve) => {
    if (entry.isFile) entry.file((f) => { out.push(f); resolve(); }, () => resolve());
    else if (entry.isDirectory) {
      const reader = entry.createReader();
      const all = [];
      const next = () => reader.readEntries(async (batch) => {
        if (!batch.length) { for (const e of all) await readEntry(e, out); resolve(); return; }
        all.push(...batch);
        next();
      }, () => resolve());
      next();
    } else resolve();
  });
}

/** Devuelve true si el arrastre es de tracking (y lo procesa). Se llama desde el manejador de "drop". */
function trackingHandleDrop(dt) {
  const entries = [...(dt.items || [])].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  const files = [...(dt.files || [])];
  const looksTracking = entries.some((e) => e.isDirectory) || files.some((f) => /\.parquet$/i.test(f.name) || /^match\.json$/i.test(f.name))
    || (files.length >= 2 && files.every((f) => /\.csv$/i.test(f.name)));
  if (!looksTracking) return false;
  (async () => {
    const out = [];
    for (const e of entries) await readEntry(e, out);
    trackingOpenFiles(out.length ? out : files);
  })();
  return true;
}

function onTrackCanvasClick(e) {
  const d = trk.data;
  const f = currentFrame();
  if (!d || f == null || !trk.geo) return;
  const r0 = cv2d().getBoundingClientRect();
  const mx = e.clientX - r0.left;
  const my = e.clientY - r0.top;
  let best = Math.max(10, 2 * trk.geo.s);
  let who = null;
  for (let r = d.fStart[f]; r < d.fStart[f + 1]; r++) {
    if (d.role[r] > R_AWAY) continue;
    const dist = Math.hypot(trk.geo.X(d.x[r]) - mx, trk.geo.Y(d.y[r]) - my);
    if (dist < best) { best = dist; who = d.tid[r]; }
  }
  trk.selected = who;
  renderTracking(true);
  if (state.tab === 'map' && settings.mapSource === 'move') renderMap();
}

function setCfg(patch) {
  Object.assign(state.project.tracking, patch);
  save();
  renderTracking(true);
  // el desfase mueve las sugerencias pendientes; el equipo y la dirección cambian el mini-mapa
  renderScrubberMarks();
  drawTimeline();
  renderDescriptorButtons();
  if (sugVisible()) renderSuggestions();
  syncInfo();
  renderShape(true);
}

$('#trackOpenBtn').addEventListener('click', () => $('#trackInput').click());
$('#trackInput').addEventListener('change', (e) => { trackingOpenFiles(e.target.files); e.target.value = ''; });
$('#trackClose').addEventListener('click', closeTracking);
$('#trackCanvas').addEventListener('click', onTrackCanvasClick);
$('#trackTeam').addEventListener('change', (e) => setCfg({ team: e.target.value }));
$('#trackFlip').addEventListener('change', (e) => setCfg({ flip: e.target.checked }));
$('#trackOffset').addEventListener('change', (e) => setCfg({ offset: num(e.target.value, 0) }));
$('#trackKickoff').addEventListener('click', () => {
  const d = trk.data;
  if (!d || !hasVideo()) return;
  const offset = round(video.currentTime - d.kickoff / d.fps, 3);
  $('#trackOffset').value = offset;
  setCfg({ offset });
  toast('Sincronizado: el saque inicial del tracking coincide con este momento del video');
});
$$('#trackNudge button').forEach((b) => b.addEventListener('click', () => {
  const offset = round((cfg()?.offset || 0) + Number(b.dataset.d), 3);
  $('#trackOffset').value = offset;
  setCfg({ offset });
}));
$('#trackLabels').addEventListener('change', (e) => { settings.trkLabels = e.target.value; saveSettings(); renderTracking(true); });
const TRK_TOGGLES = [['trackShape', 'trkShape'], ['trackStruct', 'trkStruct'], ['trackLine', 'trkLine'], ['trackControl', 'trkControl'], ['trackTrails', 'trkTrails'], ['trackAutoLoc', 'trkAutoLoc']];
for (const [id, k] of TRK_TOGGLES) {
  $(`#${id}`).addEventListener('change', (e) => { settings[k] = e.target.checked; saveSettings(); renderTracking(true); });
}
$('#trackScrub').addEventListener('input', (e) => { trk.scrubT = Number(e.target.value); renderTracking(); });
// Vista Estructura
$('#shapeRange').addEventListener('change', (e) => { shp.range = e.target.value; renderShape(true); });
$('#shapePhase').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-phase]');
  if (!b) return;
  shp.phase = b.dataset.phase;
  $$('#shapePhase button').forEach((x) => x.classList.toggle('active', x === b));
  renderShape(true);
});
$('#shapeRival').addEventListener('change', (e) => { shp.rival = e.target.checked; renderShape(true); });
$('#evoMetric').value = settings.evoMetric;
$('#evoSize').value = String(settings.evoSize);
$('#evoMetric').addEventListener('change', (e) => { settings.evoMetric = e.target.value; saveSettings(); renderEvolution(true); });
$('#evoSize').addEventListener('change', (e) => { settings.evoSize = Number(e.target.value); saveSettings(); renderEvolution(true); });
const evoCv = $('#evoCanvas');
evoCv.addEventListener('mousemove', (e) => {
  const i = evoSegAt(e.clientX);
  if (i !== evo.hover) { evo.hover = i; renderEvolution(true); }
});
evoCv.addEventListener('mouseleave', () => { if (evo.hover !== -1) { evo.hover = -1; renderEvolution(true); } });
evoCv.addEventListener('click', (e) => { const i = evoSegAt(e.clientX); if (i >= 0) evoSelect(i); });
onRender(() => renderShape());

$('#locFromTrack').addEventListener('click', () => {
  const ev = selectedEvent();
  if (!ev) { toast('Primero crea o selecciona un evento'); return; }
  const res = trackingLocate(ev);
  if (res) { commit(); toast(`Desde el tracking: ${res}`); }
});

video.addEventListener('play', () => { if (trk.data && !trk.raf) trk.raf = requestAnimationFrame(trackingLoop); });
for (const evName of ['seeked', 'timeupdate', 'pause']) video.addEventListener(evName, () => { renderTracking(); renderShape(); });
video.addEventListener('loadedmetadata', () => { if (trk.data) syncTrackingUI(); });
new ResizeObserver(() => { renderTracking(true); renderShape(true); }).observe($('#ws-track'));

syncTrackingUI(); // sin datos: muestra la explicación y oculta la cancha vacía

if (state.project.tracking?.label) {
  const hint = $('#videoHint');
  hint.textContent += ` Este partido tenía tracking (${state.project.tracking.label}): vuelve a abrirlo en el espacio Tracking.`;
}
