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

/** Convierte una posición del tracking a la mini-cancha (0–100, nuestro equipo ataca →). */
function toLoc(d, f, x, y) {
  const team = cfg()?.team === 'away' ? R_AWAY : R_HOME;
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
  const team = cfg()?.team === 'away' ? R_AWAY : R_HOME;
  let best = 3;
  let who = -1;
  for (let r = d.fStart[hit.f]; r < d.fStart[hit.f + 1]; r++) {
    if (d.role[r] !== team || !d.obs[r]) continue;
    const dist = Math.hypot(d.x[r] - d.x[hit.r], d.y[r] - d.y[hit.r]);
    if (dist <= best) { best = dist; who = r; }
  }
  if (who >= 0 && d.jersey?.has(d.tid[who])) {
    const num = String(d.jersey.get(d.tid[who]));
    for (const [g, list] of groups()) {
      if (!/jugador|player|dorsal/.test(fold(g))) continue;
      const dsc = list.find((x) => fold(x.name).replace(/[^0-9]/g, '') === num);
      if (dsc && !ev.descriptors.some((id) => list.some((x) => x.id === id))) {
        ev.descriptors.push(dsc.id);
        parts.push(`${dsc.name}`);
      }
      break;
    }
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
  const key = `${f}|${trk.selected}|${JSON.stringify(cfg())}|${settings.trkLabels}${settings.trkShape}${settings.trkLine}${settings.trkControl}${settings.trkTrails}`;
  if (!force && key === trk.lastKey) return;
  trk.lastKey = key;

  const cv = cv2d();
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

  renderStats(d, f, shapes, lines, control);
}

function renderStats(d, f, shapes, lines, control) {
  const pc = [d.possCum[f * 2], d.possCum[f * 2 + 1]];
  const tot = pc[0] + pc[1];
  const pct = (i) => (tot ? `${Math.round((pc[i] / tot) * 100)}%` : '—');
  const m = (v, u = 'm') => (v == null ? '—' : `${v.toFixed(1)} ${u}`);
  const row = (label, a, b) => `<tr><th>${label}</th><td>${a}</td><td>${b}</td></tr>`;
  let h = `<table class="trk-table"><thead><tr><th></th>
    <th><span class="ev-dot" style="--c:${d.home.colour}"></span>${esc(d.home.name)}</th>
    <th><span class="ev-dot" style="--c:${d.away.colour}"></span>${esc(d.away.name)}</th></tr></thead><tbody>`;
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
  trk.raf = video.paused ? 0 : requestAnimationFrame(trackingLoop);
}

function syncTrackingUI() {
  const d = trk.data;
  $('#trackPanel').classList.toggle('hidden', !d);
  $('#locFromTrack').classList.toggle('hidden', !d);
  if (!d) return;
  const c = cfg();
  $('#trackLabel').textContent = d.label;
  $('#trackTeam').innerHTML = `<option value="home">${esc(d.home.name)}</option><option value="away">${esc(d.away.name)}</option>`;
  $('#trackTeam').value = c.team;
  $('#trackOffset').value = c.offset;
  $('#trackFlip').checked = !!c.flip;
  $('#trackLabels').value = settings.trkLabels;
  for (const [id, k] of [['trackShape', 'trkShape'], ['trackLine', 'trkLine'], ['trackControl', 'trkControl'], ['trackTrails', 'trkTrails'], ['trackAutoLoc', 'trkAutoLoc']]) $(`#${id}`).checked = !!settings[k];
  const scrub = $('#trackScrub');
  scrub.classList.toggle('hidden', hasVideo());
  scrub.max = String(Math.max(0, (d.n - 1) / d.fps));
  scrub.value = String(trk.scrubT);
  $('#trackSyncRow').classList.toggle('hidden', !hasVideo());
  renderTracking(true);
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
    toast(`Tracking cargado: ${d.label}${d.dirSource === 'desconocida' ? ' (dirección de ataque desconocida)' : ''}`);
  } catch (err) {
    console.error(err);
    toast(`No se pudo leer el tracking: ${err.message}`);
  }
}

function closeTracking() {
  trk.data = null;
  trk.selected = null;
  syncTrackingUI();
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
}

function setCfg(patch) {
  Object.assign(state.project.tracking, patch);
  save();
  renderTracking(true);
}

$('#trackBtn').addEventListener('click', () => $('#trackInput').click());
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
for (const [id, k] of [['trackShape', 'trkShape'], ['trackLine', 'trkLine'], ['trackControl', 'trkControl'], ['trackTrails', 'trkTrails'], ['trackAutoLoc', 'trkAutoLoc']]) {
  $(`#${id}`).addEventListener('change', (e) => { settings[k] = e.target.checked; saveSettings(); renderTracking(true); });
}
$('#trackScrub').addEventListener('input', (e) => { trk.scrubT = Number(e.target.value); renderTracking(); });
$('#locFromTrack').addEventListener('click', () => {
  const ev = selectedEvent();
  if (!ev) { toast('Primero crea o selecciona un evento'); return; }
  const res = trackingLocate(ev);
  if (res) { commit(); toast(`Desde el tracking: ${res}`); }
});

video.addEventListener('play', () => { if (trk.data && !trk.raf) trk.raf = requestAnimationFrame(trackingLoop); });
for (const evName of ['seeked', 'timeupdate', 'pause']) video.addEventListener(evName, () => renderTracking());
video.addEventListener('loadedmetadata', () => { if (trk.data) syncTrackingUI(); });
new ResizeObserver(() => renderTracking(true)).observe($('#trackPanel'));

if (state.project.tracking?.label) {
  const hint = $('#videoHint');
  hint.textContent += ` Este partido tenía tracking (${state.project.tracking.label}): vuelve a abrirlo con "Tracking".`;
}
