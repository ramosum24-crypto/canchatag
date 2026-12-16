'use strict';
/*
 * TROPSIQ (antes CanchaTag) — etiquetado de video para análisis de fútbol.
 * Todo funciona en el navegador: el video se abre desde tu computadora
 * y el análisis se guarda en este navegador (localStorage) y en archivos .json.
 *
 * Formato del proyecto (versión 2, compatible con la 1):
 *   events[].loc        { x, y } o { x, y, x2, y2 } en 0–100 (ataque hacia la derecha)
 *   telestrations[]     { id, t, duration, eventId|null, shapes: [{ tool, color, pts }] }
 *   id                  identificador del proyecto (para reconectar su video)
 */

/* ============================================================
 * Utilidades
 * ============================================================ */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const uid = () => Math.random().toString(36).slice(2, 10);
const STORAGE_KEY = 'canchatag.project.v1'; // nombre anterior: se mantiene para no perder análisis guardados
const SETTINGS_KEY = 'canchatag.settings';
const FRAME = 1 / 30;
const RESERVED_KEYS = new Set(['j', 'k', 'l']);
const TELE_TOL = 0.06;          // segundos de tolerancia para "estar" en un dibujo
const FWD_RATES = [1, 1.5, 2, 4];
const REV_RATES = [1, 2, 4];
const DRAW_TOOLS = new Set(['pen', 'arrow', 'line', 'circle', 'zone', 'spotlight', 'chain', 'curve']);
const PW = 105;                 // medidas de la cancha en metros (para dibujar)
const PH = 68;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[ch]));
const num = (v, def = 0) => (Number.isFinite(Number(v)) && v !== '' && v !== null ? Number(v) : def);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const round = (v, d = 1) => Math.round(v * 10 ** d) / 10 ** d;
const safeColor = (c, def = '#2563eb') => (/^#[0-9a-f]{6}$/i.test(String(c)) ? String(c) : def);
const fold = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const cleanKey = (k) => {
  const ch = String(k ?? '').trim().slice(0, 1).toLowerCase();
  return /^[a-z0-9ñ]$/.test(ch) ? ch : '';
};
const panelKey = (k) => { const c = cleanKey(k); return RESERVED_KEYS.has(c) ? '' : c; };

function fmt(t) {
  if (!Number.isFinite(t) || t < 0) t = 0;
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
const fmtT = (t) => `${fmt(t)}.${Math.floor(((t % 1) + 1e-6) * 10)}`;

function el(tag, className) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  return e;
}

/* Dentro del programa de escritorio (Tauri) existe window.__TAURI__; en el navegador no. */
const TAURI = window.__TAURI__ || null;

/** Guarda un archivo de texto. Devuelve false si la usuaria canceló. */
async function download(filename, text, type) {
  if (TAURI) {
    const ext = filename.split('.').pop();
    const path = await TAURI.dialog.save({
      defaultPath: filename,
      filters: [{ name: ext === 'csv' ? 'Tabla CSV' : 'Proyecto TROPSIQ', extensions: [ext] }],
    });
    if (!path) return false;
    await TAURI.core.invoke('save_text', { path, contents: text });
    return true;
  }
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = el('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

const slug = (s) => (String(s).trim().replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, '_') || 'partido');

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2800);
}

/* ============================================================
 * Ajustes del usuario (no forman parte del proyecto)
 * ============================================================ */
const settings = { autoFreeze: true, teleDur: 3, autoZone: true, mapMode: 'points', mapSource: 'origin' };
try { Object.assign(settings, JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')); } catch { /* ajustes por defecto */ }
const saveSettings = () => { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* sin espacio */ } };

/* ============================================================
 * Plantilla y datos del proyecto
 * ============================================================ */
function defaultPanel() {
  const categories = [
    ['Ataque posicional', '#2563eb', 'q', 5, 10],
    ['Contraataque', '#0891b2', 'w', 5, 8],
    ['Transición defensiva', '#ea580c', 'e', 5, 8],
    ['Pérdida', '#dc2626', 'r', 5, 5],
    ['Recuperación', '#16a34a', 't', 5, 5],
    ['Tiro', '#7c3aed', 'y', 8, 4],
    ['Córner', '#ca8a04', 'u', 3, 12],
    ['Tiro libre', '#a16207', 'i', 3, 12],
    ['Gol a favor', '#059669', 'o', 15, 5],
    ['Gol en contra', '#9f1239', 'p', 15, 5],
  ].map(([name, color, key, pre, post]) => ({ id: uid(), name, color, key, pre, post, mode: 'instant' }));

  const descriptors = [
    ['Zona', 'Defensiva', '1'], ['Zona', 'Media', '2'], ['Zona', 'Ofensiva', '3'],
    ['Carril', 'Izquierdo', '4'], ['Carril', 'Central', '5'], ['Carril', 'Derecho', '6'],
    ['Resultado', 'Exitoso', 'z'], ['Resultado', 'Fallido', 'x'],
    ...Array.from({ length: 11 }, (_, i) => ['Jugadora', `#${i + 1}`, '']),
  ].map(([group, name, key]) => ({ id: uid(), group, name, key }));

  return { categories, descriptors };
}

function newProject(panel = defaultPanel()) {
  return {
    version: 2,
    id: uid(),
    name: 'Partido sin nombre',
    videoName: '',
    categories: panel.categories,
    descriptors: panel.descriptors,
    events: [],
    telestrations: [],
    tracking: null,
  };
}

function normalizeLoc(l) {
  if (!l || typeof l !== 'object') return null;
  const x = Number(l.x);
  const y = Number(l.y);
  if (l.x == null || l.y == null || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  const loc = { x: round(clamp(x, 0, 100)), y: round(clamp(y, 0, 100)) };
  const x2 = Number(l.x2);
  const y2 = Number(l.y2);
  if (l.x2 != null && l.y2 != null && Number.isFinite(x2) && Number.isFinite(y2)) {
    loc.x2 = round(clamp(x2, 0, 100));
    loc.y2 = round(clamp(y2, 0, 100));
  }
  return loc;
}

function normalizeShape(s) {
  if (!s || !DRAW_TOOLS.has(s.tool) || !Array.isArray(s.pts)) return null;
  const pts = s.pts
    .filter((p) => Array.isArray(p) && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
    .map((p) => [Number(p[0]), Number(p[1])]);
  if (!pts.length) return null;
  return { tool: s.tool, color: safeColor(s.color, '#ffe14d'), pts };
}

/** Limpia y valida un proyecto leído de un archivo o del navegador (acepta versión 1 y 2). */
function normalizeProject(p) {
  if (!p || !Array.isArray(p.categories) || !Array.isArray(p.descriptors) || !Array.isArray(p.events)) {
    throw new Error('El archivo no es un proyecto de TROPSIQ');
  }
  const categories = p.categories.map((c) => ({
    id: String(c.id || uid()),
    name: String(c.name || 'Evento'),
    color: safeColor(c.color),
    key: panelKey(c.key),
    pre: Math.max(0, num(c.pre, 5)),
    post: Math.max(0, num(c.post, 5)),
    mode: c.mode === 'duration' ? 'duration' : 'instant',
  }));
  const descriptors = p.descriptors.map((d) => ({
    id: String(d.id || uid()),
    group: String(d.group || 'General'),
    name: String(d.name || 'Descriptor'),
    key: panelKey(d.key),
  }));
  const catIds = new Set(categories.map((c) => c.id));
  const descIds = new Set(descriptors.map((d) => d.id));
  const events = p.events
    .filter((e) => catIds.has(String(e.catId)) && Number.isFinite(Number(e.start)) && Number.isFinite(Number(e.end)))
    .map((e) => ({
      id: String(e.id || uid()),
      catId: String(e.catId),
      t: num(e.t, num(e.start)),
      start: num(e.start),
      end: num(e.end),
      descriptors: Array.isArray(e.descriptors) ? e.descriptors.map(String).filter((id) => descIds.has(id)) : [],
      note: String(e.note || ''),
      loc: normalizeLoc(e.loc),
    }))
    .sort((a, b) => a.start - b.start);
  const evIds = new Set(events.map((e) => e.id));
  const telestrations = (Array.isArray(p.telestrations) ? p.telestrations : [])
    .filter((t) => t && Number.isFinite(Number(t.t)))
    .map((t) => ({
      id: String(t.id || uid()),
      t: Math.max(0, Number(t.t)),
      duration: clamp(num(t.duration, 3), 0.5, 60),
      eventId: t.eventId != null && evIds.has(String(t.eventId)) ? String(t.eventId) : null,
      shapes: (Array.isArray(t.shapes) ? t.shapes : []).map(normalizeShape).filter(Boolean),
    }))
    .filter((t) => t.shapes.length)
    .sort((a, b) => a.t - b.t);
  return {
    version: 2,
    id: String(p.id || uid()),
    name: String(p.name || 'Partido sin nombre'),
    videoName: String(p.videoName || ''),
    categories,
    descriptors,
    events,
    telestrations,
    tracking: normalizeTrackingRef(p.tracking),
  };
}

/** Referencia al tracking del partido (los datos no se guardan: se vuelven a abrir). */
function normalizeTrackingRef(t) {
  if (!t || typeof t !== 'object' || !t.key) return null;
  return {
    key: String(t.key),
    label: String(t.label || ''),
    offset: num(t.offset, 0),
    team: t.team === 'away' ? 'away' : 'home',
    flip: !!t.flip,
  };
}

function loadProject() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return normalizeProject(JSON.parse(raw));
  } catch (err) {
    console.warn('No se pudo leer el proyecto guardado', err);
  }
  return newProject();
}

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.project));
  } catch (err) {
    toast('No se pudo guardar en el navegador. Usa "Guardar proyecto".');
  }
}

/* ============================================================
 * Estado
 * ============================================================ */
const state = {
  project: loadProject(),
  selectedId: null,
  filters: { mode: 'and', conds: [] }, // conds: { type: 'cat'|'desc'|'has', id }
  tab: 'list',
  queue: [],          // ids de eventos que se están reproduciendo como lista
  queueIdx: -1,
  clipEnd: null,      // segundo en el que termina el clip actual
  openDurations: {},  // catId -> segundo de inicio (eventos en modo duración)
  tool: 'none',
  shapes: [],         // trazos visibles (los del dibujo anclado en este instante)
  teleId: null,       // dibujo anclado que se está mostrando / editando
  drawing: null,      // trazo en curso
  freeze: null,       // pausa táctica en curso
  freezeSeek: false,
  skipTele: null,     // dibujo que no debe volver a congelar al reanudar
  noSkip: false,
  lastT: null,        // último tiempo visto durante la reproducción
  reverse: null,      // retroceso con J
  miniDrag: null,
  videoName: '',
  videoHandle: null,
  pendingHandle: null,
};

const video = $('#video');

const cat = (id) => state.project.categories.find((c) => c.id === id);
const desc = (id) => state.project.descriptors.find((d) => d.id === id);
const selectedEvent = () => state.project.events.find((e) => e.id === state.selectedId) || null;
const hasVideo = () => !!video.currentSrc && Number.isFinite(video.duration);
const teles = () => state.project.telestrations;
const teleById = (id) => teles().find((t) => t.id === id) || null;

function groups() {
  const map = new Map();
  for (const d of state.project.descriptors) {
    if (!map.has(d.group)) map.set(d.group, []);
    map.get(d.group).push(d);
  }
  return map;
}

/* ---------- Filtros combinados ---------- */
const condKey = (c) => `${c.type}:${c.id}`;
function condMatch(ev, c) {
  if (c.type === 'cat') return ev.catId === c.id;
  if (c.type === 'desc') return ev.descriptors.includes(c.id);
  if (c.id === 'loc') return !!ev.loc;
  if (c.id === 'tele') return teles().some((t) => t.eventId === ev.id);
  return true;
}
function passesFilter(ev) {
  const { mode, conds } = state.filters;
  if (!conds.length) return true;
  if (mode === 'or') return conds.some((c) => condMatch(ev, c));
  // Y: un evento solo tiene un tipo, así que los tipos elegidos se combinan con O entre sí.
  const cats = conds.filter((c) => c.type === 'cat');
  return (!cats.length || cats.some((c) => condMatch(ev, c)))
    && conds.filter((c) => c.type !== 'cat').every((c) => condMatch(ev, c));
}
const filteredEvents = () => state.project.events.filter(passesFilter);

function condLabel(c) {
  if (c.type === 'cat') return cat(c.id)?.name || '?';
  if (c.type === 'desc') { const d = desc(c.id); return d ? `${d.group}: ${d.name}` : '?'; }
  return c.id === 'loc' ? 'Con ubicación' : 'Con dibujo';
}

function commit() {
  save();
  renderAll();
}

/* ============================================================
 * Etiquetado
 * ============================================================ */
function tagCategory(catId) {
  if (!hasVideo()) { toast('Primero abre el video del partido'); return; }
  const c = cat(catId);
  if (!c) return;
  const t = video.currentTime;
  let start;
  let end;

  if (c.mode === 'duration') {
    const open = state.openDurations[c.id];
    if (open == null) {
      state.openDurations[c.id] = t;
      renderCategoryButtons();
      drawTimeline();
      toast(`${c.name}: inicio marcado. Pulsa otra vez para terminar.`);
      return;
    }
    delete state.openDurations[c.id];
    start = Math.min(open, t);
    end = Math.max(open, t);
    if (end - start < 0.5) end = start + 0.5;
  } else {
    start = Math.max(0, t - c.pre);
    end = Math.min(video.duration, t + c.post);
  }

  const ev = { id: uid(), catId: c.id, t, start, end, descriptors: [], note: '', loc: null };
  if (typeof trackingAutoTag === 'function') trackingAutoTag(ev);
  state.project.events.push(ev);
  state.project.events.sort((a, b) => a.start - b.start);
  state.selectedId = ev.id;
  commit();
  flashButton(c.id);
  scrollSelectedIntoView();
}

function flashButton(catId) {
  const b = $(`.cat-btn[data-id="${CSS.escape(catId)}"]`);
  if (!b) return;
  b.classList.add('flash');
  setTimeout(() => b.classList.remove('flash'), 180);
}

function toggleDescriptor(descId) {
  const ev = selectedEvent();
  if (!ev) { toast('Primero crea o selecciona un evento'); return; }
  const i = ev.descriptors.indexOf(descId);
  if (i >= 0) ev.descriptors.splice(i, 1);
  else ev.descriptors.push(descId);
  commit();
}

function selectEvent(id, seek) {
  state.selectedId = id;
  const ev = selectedEvent();
  if (seek && ev && hasVideo()) {
    cancelQueue();
    stopReverse();
    video.currentTime = ev.start;
  }
  renderEventList();
  renderDescriptorButtons();
  if (state.tab === 'map') renderMap();
  drawTimeline();
}

function deleteEvent(id) {
  const ev = state.project.events.find((e) => e.id === id);
  if (!ev) return;
  const c = cat(ev.catId);
  if (!confirm(`¿Borrar el evento "${c ? c.name : ''}" de ${fmt(ev.start)}?`)) return;
  state.project.events = state.project.events.filter((e) => e.id !== id);
  for (const t of teles()) if (t.eventId === id) t.eventId = null; // el dibujo queda como anotación libre
  if (state.selectedId === id) state.selectedId = null;
  commit();
}

function editNote(id) {
  const ev = state.project.events.find((e) => e.id === id);
  if (!ev) return;
  const note = prompt('Nota para este evento:', ev.note);
  if (note === null) return;
  ev.note = note.trim();
  commit();
}

function scrollSelectedIntoView() {
  const li = $('#eventList .ev.selected');
  if (li) li.scrollIntoView({ block: 'nearest' });
}

/* ---------- Zona y carril automáticos desde la mini-cancha ---------- */
const ZONE_PREFIX = [
  ['def', 'ini', 'sal', 'baj', 'prop'],      // tercio defensivo
  ['med', 'cre', 'cen', 'int'],              // tercio medio
  ['ofe', 'ata', 'fin', 'ult', 'riv'],       // tercio ofensivo
];
const LANE_PREFIX = [['izq'], ['cen', 'int', 'med'], ['der']];
const STOP = new Set(['zona', 'de', 'del', 'la', 'el', 'carril', 'tercio', 'pasillo', 'banda']);

function pickByPrefix(list, prefixes) {
  return list.find((d) => fold(d.name).split(/[^a-z0-9]+/)
    .filter((w) => w && !STOP.has(w))
    .some((w) => prefixes.some((p) => w.startsWith(p))));
}

function autoZoneFromLoc(ev) {
  if (!settings.autoZone || !ev.loc) return false;
  const third = (v) => (v < 100 / 3 ? 0 : v < 200 / 3 ? 1 : 2);
  let changed = false;
  let zoneDone = false;
  let laneDone = false;
  for (const [g, list] of groups()) {
    const name = fold(g);
    let d = null;
    if (!zoneDone && /zona|tercio/.test(name)) { d = pickByPrefix(list, ZONE_PREFIX[third(ev.loc.x)]); zoneDone = !!d; }
    else if (!laneDone && /carril|pasillo|banda/.test(name)) { d = pickByPrefix(list, LANE_PREFIX[third(ev.loc.y)]); laneDone = !!d; }
    if (!d) continue;
    const ids = new Set(list.map((x) => x.id));
    const before = ev.descriptors.join();
    ev.descriptors = ev.descriptors.filter((id) => !ids.has(id));
    ev.descriptors.push(d.id);
    if (ev.descriptors.join() !== before) changed = true;
  }
  return changed;
}

/* ============================================================
 * Reproducción de clips
 * ============================================================ */
function playQueue(ids) {
  if (!hasVideo()) { toast('Primero abre el video del partido'); return; }
  if (!ids.length) { toast('No hay clips para reproducir'); return; }
  state.queue = ids;
  state.queueIdx = 0;
  startClip();
}

function startClip() {
  const ev = state.project.events.find((e) => e.id === state.queue[state.queueIdx]);
  if (!ev) { stopQueue(); return; }
  setTool('none');
  endFreeze(false);
  stopReverse();
  state.selectedId = ev.id;
  state.clipEnd = ev.end;
  state.noSkip = true; // un dibujo justo al inicio del clip también debe congelar
  video.currentTime = ev.start;
  video.play();
  const c = cat(ev.catId);
  $('#playStatusText').textContent = `Clip ${state.queueIdx + 1} de ${state.queue.length}: ${c ? c.name : ''} (${fmt(ev.start)})`;
  $('#playStatus').classList.remove('hidden');
  renderEventList();
  renderDescriptorButtons();
  scrollSelectedIntoView();
}

function stepClip(delta) {
  if (!state.queue.length) return;
  const next = state.queueIdx + delta;
  if (next < 0) { state.queueIdx = 0; startClip(); return; }
  if (next >= state.queue.length) { stopQueue(); return; }
  state.queueIdx = next;
  startClip();
}

function cancelQueue() {
  state.queue = [];
  state.queueIdx = -1;
  state.clipEnd = null;
  $('#playStatus').classList.add('hidden');
}

function stopQueue() {
  video.pause();
  cancelQueue();
  renderEventList();
}

function checkClipEnd() {
  if (state.clipEnd != null && video.currentTime >= state.clipEnd) stepClip(1);
}

/* ============================================================
 * Renderizado del panel, la lista y la matriz
 * ============================================================ */
function renderAll() {
  renderCategoryButtons();
  renderDescriptorButtons();
  renderFilters();
  renderEventList();
  renderMatrix();
  renderMap();
  drawTimeline();
}

function renderCategoryButtons() {
  const box = $('#categoryButtons');
  box.innerHTML = '';
  for (const c of state.project.categories) {
    const b = el('button', 'cat-btn' + (state.openDurations[c.id] != null ? ' recording' : ''));
    b.type = 'button';
    b.dataset.id = c.id;
    b.style.setProperty('--c', safeColor(c.color));
    b.title = c.mode === 'duration'
      ? 'Modo duración: pulsa al empezar y otra vez al terminar'
      : `Guarda ${c.pre} s antes y ${c.post} s después del clic`;
    b.innerHTML = `<span>${esc(c.name)}${c.mode === 'duration' ? ' ⏱' : ''}</span>${c.key ? `<kbd>${esc(c.key.toUpperCase())}</kbd>` : ''}`;
    b.addEventListener('click', () => tagCategory(c.id));
    box.appendChild(b);
  }
  if (!state.project.categories.length) {
    box.innerHTML = '<p class="muted small">No hay eventos. Usa "Editar panel" para crearlos.</p>';
  }
}

function renderDescriptorButtons() {
  const box = $('#descriptorButtons');
  box.innerHTML = '';
  const ev = selectedEvent();
  const c = ev && cat(ev.catId);
  $('#descTarget').textContent = ev ? `→ ${c ? c.name : ''} (${fmt(ev.t)})` : 'crea o selecciona un evento';
  for (const [g, list] of groups()) {
    const wrap = el('div', 'desc-group');
    const title = el('div', 'desc-group-title');
    title.textContent = g;
    const row = el('div', 'desc-row');
    for (const d of list) {
      const b = el('button', 'desc-btn' + (ev && ev.descriptors.includes(d.id) ? ' on' : ''));
      b.type = 'button';
      b.disabled = !ev;
      b.innerHTML = esc(d.name) + (d.key ? ` <kbd>${esc(d.key.toUpperCase())}</kbd>` : '');
      b.addEventListener('click', () => toggleDescriptor(d.id));
      row.appendChild(b);
    }
    wrap.append(title, row);
    box.appendChild(wrap);
  }
  renderMiniPitch();
}

function renderFilters() {
  const f = state.filters;
  f.conds = f.conds.filter((c) => (c.type === 'cat' ? !!cat(c.id) : c.type === 'desc' ? !!desc(c.id) : c.type === 'has'));
  const used = new Set(f.conds.map(condKey));
  const opt = (c, label) => `<option value="${esc(condKey(c))}"${used.has(condKey(c)) ? ' disabled' : ''}>${esc(label)}</option>`;

  let h = '<option value="">＋ Añadir filtro…</option><optgroup label="Evento">' +
    state.project.categories.map((c) => opt({ type: 'cat', id: c.id }, c.name)).join('') + '</optgroup>';
  for (const [g, list] of groups()) {
    h += `<optgroup label="${esc(g)}">` + list.map((d) => opt({ type: 'desc', id: d.id }, d.name)).join('') + '</optgroup>';
  }
  h += '<optgroup label="Otros">' + opt({ type: 'has', id: 'loc' }, 'Con ubicación') + opt({ type: 'has', id: 'tele' }, 'Con dibujo') + '</optgroup>';
  $('#filterAdd').innerHTML = h;

  const modeBtn = $('#filterMode');
  modeBtn.textContent = f.mode === 'and' ? 'Todas (Y)' : 'Alguna (O)';
  modeBtn.classList.toggle('or', f.mode === 'or');
  modeBtn.title = f.mode === 'and'
    ? 'Y: el evento debe cumplir todas las condiciones (los tipos de evento se suman entre sí). Clic para cambiar a O.'
    : 'O: basta con que el evento cumpla una condición. Clic para cambiar a Y.';

  const chips = $('#filterChips');
  chips.innerHTML = f.conds.map((c, i) => {
    const color = c.type === 'cat' ? safeColor(cat(c.id)?.color) : '';
    const join = i ? `<span class="fjoin">${f.mode === 'and' && !(c.type === 'cat' && f.conds[i - 1].type === 'cat') ? 'Y' : 'O'}</span>` : '';
    return `${join}<span class="fchip${color ? ' cat' : ''}" style="${color ? `--c:${color}` : ''}">${esc(condLabel(c))}<button type="button" data-i="${i}" title="Quitar">✕</button></span>`;
  }).join('');
}

function refreshFiltered() {
  renderFilters();
  renderEventList();
  renderMap();
  drawTimeline();
}

function renderEventList() {
  const list = $('#eventList');
  list.innerHTML = '';
  const evs = filteredEvents();
  const total = state.project.events.length;
  $('#eventCount').textContent = evs.length === total ? `${total} eventos` : `${evs.length} de ${total} eventos`;
  if (!evs.length) {
    const li = el('li', 'empty');
    li.textContent = total
      ? 'Ningún evento coincide con el filtro.'
      : 'Aún no hay eventos. Reproduce el video y pulsa los botones del panel.';
    list.appendChild(li);
    return;
  }
  const teleCount = {};
  for (const t of teles()) if (t.eventId) teleCount[t.eventId] = (teleCount[t.eventId] || 0) + 1;
  const playingId = state.queue[state.queueIdx];
  for (const ev of evs) {
    const c = cat(ev.catId);
    const li = el('li', 'ev' + (ev.id === state.selectedId ? ' selected' : '') + (ev.id === playingId ? ' playing' : ''));
    li.style.setProperty('--c', safeColor(c?.color));
    const chips = ev.descriptors.map(desc).filter(Boolean)
      .map((d) => `<span class="chip" title="${esc(d.group)}">${esc(d.name)}</span>`).join('');
    const icons = (ev.loc ? `<span class="chip ico" title="${ev.loc.x2 != null ? 'Origen y destino en el mapa' : 'Ubicado en el mapa'}">📍${ev.loc.x2 != null ? '→' : ''}</span>` : '')
      + (teleCount[ev.id] ? `<span class="chip ico" title="Dibujos anclados">✏️ ${teleCount[ev.id]}</span>` : '');
    li.innerHTML = `
      <div class="ev-main"><span class="ev-name">${esc(c ? c.name : '(sin categoría)')}</span>
        <span class="ev-time">${fmt(ev.start)}–${fmt(ev.end)}</span></div>
      <div class="ev-chips">${icons}${chips}${ev.note ? `<span class="ev-note">“${esc(ev.note)}”</span>` : ''}</div>
      <div class="ev-actions">
        <button type="button" data-a="play" title="Ver clip">▶</button>
        <button type="button" data-a="note" title="Escribir nota">✎</button>
        <button type="button" data-a="del" title="Borrar evento">✕</button>
      </div>`;
    li.addEventListener('click', (e) => {
      const a = e.target.closest('button')?.dataset.a;
      if (a === 'play') playQueue([ev.id]);
      else if (a === 'note') editNote(ev.id);
      else if (a === 'del') deleteEvent(ev.id);
      else selectEvent(ev.id, true);
    });
    list.appendChild(li);
  }
}

function renderMatrix() {
  const box = $('#matrix');
  const cats = state.project.categories;
  const g = groups();
  if (!cats.length) { box.innerHTML = '<p class="muted">No hay eventos en el panel.</p>'; return; }

  let h = '<table class="matrix"><thead><tr><th rowspan="2">Evento</th><th rowspan="2">Total</th>';
  for (const [name, list] of g) h += `<th colspan="${list.length}" class="grp">${esc(name)}</th>`;
  h += '</tr><tr>';
  for (const [, list] of g) for (const d of list) h += `<th>${esc(d.name)}</th>`;
  h += '</tr></thead><tbody>';

  for (const c of cats) {
    const evs = state.project.events.filter((e) => e.catId === c.id);
    h += `<tr><th class="rowh"><span class="ev-dot" style="--c:${safeColor(c.color)}"></span>${esc(c.name)}</th>`;
    h += `<td class="total ${evs.length ? 'hit' : ''}" data-c="${esc(c.id)}" data-d="">${evs.length}</td>`;
    for (const [, list] of g) {
      for (const d of list) {
        const n = evs.filter((e) => e.descriptors.includes(d.id)).length;
        h += `<td class="${n ? 'hit' : ''}" data-c="${esc(c.id)}" data-d="${esc(d.id)}">${n || ''}</td>`;
      }
    }
    h += '</tr>';
  }
  h += '</tbody></table>';
  box.innerHTML = h;
}

function showTab(name) {
  state.tab = name;
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  for (const n of ['list', 'matrix', 'map']) $(`#tab-${n}`).classList.toggle('hidden', name !== n);
  if (name === 'map') renderMap();
}

/* ============================================================
 * Cancha (mini-cancha de etiquetado y mapa grande)
 * ============================================================ */
const PX = (v) => round((v / 100) * PW, 2);
const PY = (v) => round((v / 100) * PH, 2);

function pitchSVG() {
  let stripes = '';
  for (let i = 1; i < 10; i += 2) stripes += `<rect x="${i * 10.5}" y="0" width="10.5" height="68" class="p-stripe"/>`;
  return `<rect x="-2" y="-2" width="109" height="72" class="p-out"/>
    <rect x="0" y="0" width="105" height="68" class="p-grass"/>${stripes}
    <g class="p-thirds"><line x1="35" y1="0" x2="35" y2="68"/><line x1="70" y1="0" x2="70" y2="68"/>
      <line x1="0" y1="22.67" x2="105" y2="22.67"/><line x1="0" y1="45.33" x2="105" y2="45.33"/></g>
    <g class="p-lines">
      <rect x="0" y="0" width="105" height="68"/>
      <line x1="52.5" y1="0" x2="52.5" y2="68"/>
      <circle cx="52.5" cy="34" r="9.15"/>
      <rect x="0" y="13.84" width="16.5" height="40.32"/><rect x="0" y="24.84" width="5.5" height="18.32"/>
      <rect x="88.5" y="13.84" width="16.5" height="40.32"/><rect x="99.5" y="24.84" width="5.5" height="18.32"/>
      <path d="M16.5,26.69 A9.15,9.15 0 0 1 16.5,41.31"/><path d="M88.5,26.69 A9.15,9.15 0 0 0 88.5,41.31"/>
      <rect x="-1.5" y="30.34" width="1.5" height="7.32"/><rect x="105" y="30.34" width="1.5" height="7.32"/>
    </g>
    <g class="p-spots"><circle cx="52.5" cy="34" r=".45"/><circle cx="11" cy="34" r=".45"/><circle cx="94" cy="34" r=".45"/></g>`;
}

function arrowSVG(x1, y1, x2, y2, color, w, head) {
  const ang = Math.atan2(y2 - y1, x2 - x1);
  const bx = x2 - head * 0.8 * Math.cos(ang);
  const by = y2 - head * 0.8 * Math.sin(ang);
  const p = (a) => `${round(x2 - head * Math.cos(a), 2)},${round(y2 - head * Math.sin(a), 2)}`;
  return `<line x1="${x1}" y1="${y1}" x2="${round(bx, 2)}" y2="${round(by, 2)}" stroke="${color}" stroke-width="${w}" stroke-linecap="round"/>`
    + `<polygon points="${x2},${y2} ${p(ang - 0.45)} ${p(ang + 0.45)}" fill="${color}"/>`;
}

function locSVG(loc, color, size = 1) {
  const x = PX(loc.x);
  const y = PY(loc.y);
  if (loc.x2 == null) return `<circle cx="${x}" cy="${y}" r="${1.5 * size}" fill="${color}" class="mk-dot"/>`;
  return arrowSVG(x, y, PX(loc.x2), PY(loc.y2), color, 0.6 * size, 2.2 * size)
    + `<circle cx="${x}" cy="${y}" r="${0.95 * size}" fill="${color}" class="mk-dot"/>`;
}

function svgPoint(svg, e) {
  const pt = svg.createSVGPoint();
  pt.x = e.clientX;
  pt.y = e.clientY;
  const p = pt.matrixTransform(svg.getScreenCTM().inverse());
  return { ux: p.x, uy: p.y, x: clamp((p.x / PW) * 100, 0, 100), y: clamp((p.y / PH) * 100, 0, 100) };
}

function renderMiniPitch() {
  const svg = $('#miniPitch');
  const ev = selectedEvent();
  svg.classList.toggle('disabled', !ev);
  const loc = state.miniDrag ? state.miniDrag.loc : ev?.loc;
  const color = ev ? safeColor(cat(ev.catId)?.color) : '#fff';
  svg.innerHTML = pitchSVG() + (loc ? `<g class="mk sel">${locSVG(loc, color, 1.2)}</g>` : '')
    + (!ev ? '<text x="52.5" y="36" class="p-msg">Selecciona un evento</text>' : '');
  $('#clearLoc').disabled = !ev || !ev.loc;
}

function onMiniDown(e) {
  const ev = selectedEvent();
  if (!ev) { toast('Primero crea o selecciona un evento'); return; }
  const svg = $('#miniPitch');
  svg.setPointerCapture(e.pointerId);
  const p = svgPoint(svg, e);
  state.miniDrag = { p, loc: { x: round(p.x), y: round(p.y) } };
  renderMiniPitch();
}
function onMiniMove(e) {
  const d = state.miniDrag;
  if (!d) return;
  const p = svgPoint($('#miniPitch'), e);
  const far = Math.hypot(p.ux - d.p.ux, p.uy - d.p.uy) > 2.5; // más de 2,5 m = pase / tiro
  d.loc = far ? { x: round(d.p.x), y: round(d.p.y), x2: round(p.x), y2: round(p.y) } : { x: round(d.p.x), y: round(d.p.y) };
  renderMiniPitch();
}
function onMiniUp() {
  const d = state.miniDrag;
  if (!d) return;
  state.miniDrag = null;
  const ev = selectedEvent();
  if (!ev) { renderMiniPitch(); return; }
  ev.loc = d.loc;
  const auto = autoZoneFromLoc(ev);
  commit();
  if (auto) toast('Zona y carril marcados desde la cancha');
}

/* ---------- Mapa grande: puntos/flechas y mapa de calor ---------- */
const HEAT_STOPS = [
  [0, [30, 60, 255, 0]], [0.15, [30, 90, 255, 0.45]], [0.4, [0, 210, 160, 0.6]],
  [0.65, [255, 225, 40, 0.72]], [1, [240, 40, 30, 0.85]],
];
function heatColor(v) {
  for (let i = 1; i < HEAT_STOPS.length; i++) {
    const [b, cb] = HEAT_STOPS[i];
    const [a, ca] = HEAT_STOPS[i - 1];
    if (v <= b) {
      const k = (v - a) / (b - a);
      return ca.map((x, j) => x + (cb[j] - x) * k);
    }
  }
  return HEAT_STOPS[HEAT_STOPS.length - 1][1];
}

function heatmapDataURL(points) {
  const GW = 210;
  const GH = 136;
  const S = GW / PW;
  const sigma = 4.5 * S;
  const R = Math.ceil(sigma * 3);
  const grid = new Float32Array(GW * GH);
  for (const [px, py] of points) {
    const cx = (px / 100) * GW;
    const cy = (py / 100) * GH;
    for (let y = Math.max(0, Math.floor(cy - R)); y < Math.min(GH, cy + R); y++) {
      for (let x = Math.max(0, Math.floor(cx - R)); x < Math.min(GW, cx + R); x++) {
        const d2 = (x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2;
        grid[y * GW + x] += Math.exp(-d2 / (2 * sigma * sigma));
      }
    }
  }
  let max = 0;
  for (const v of grid) if (v > max) max = v;
  const cv = el('canvas');
  cv.width = GW;
  cv.height = GH;
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(GW, GH);
  for (let i = 0; i < grid.length; i++) {
    const [r, g, b, a] = heatColor(max ? grid[i] / max : 0);
    img.data.set([r, g, b, Math.round(a * 255)], i * 4);
  }
  ctx.putImageData(img, 0, 0);
  return cv.toDataURL();
}

function renderMap() {
  if (state.tab !== 'map') return;
  const svg = $('#bigPitch');
  const mode = settings.mapMode;
  $$('#mapMode button').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  $('#mapSource').value = settings.mapSource;
  $('#mapSource').classList.toggle('hidden', mode !== 'heat');

  const evs = filteredEvents();
  const located = evs.filter((e) => e.loc);
  let body = '';
  let info = `${located.length} de ${evs.length} eventos filtrados tienen ubicación`;
  const counts = new Map();

  if (mode === 'heat') {
    const useDest = settings.mapSource === 'dest';
    const pts = located
      .filter((e) => !useDest || e.loc.x2 != null)
      .map((e) => (useDest ? [e.loc.x2, e.loc.y2] : [e.loc.x, e.loc.y]));
    if (useDest) info += ` · ${pts.length} con destino`;
    if (pts.length) body = `<image href="${heatmapDataURL(pts)}" x="0" y="0" width="105" height="68" preserveAspectRatio="none"/>`;
    $('#mapLegend').innerHTML = '<span class="muted small">Menos</span><span class="heat-scale"></span><span class="muted small">Más</span>';
  } else {
    const ordered = [...located].sort((a, b) => (a.id === state.selectedId) - (b.id === state.selectedId));
    for (const ev of ordered) {
      const c = cat(ev.catId);
      const color = safeColor(c?.color);
      counts.set(ev.catId, (counts.get(ev.catId) || 0) + 1);
      body += `<g class="mk${ev.id === state.selectedId ? ' sel' : ''}" data-id="${esc(ev.id)}"><title>${esc(c?.name || '')} · ${fmt(ev.t)}</title>${locSVG(ev.loc, color)}</g>`;
    }
    $('#mapLegend').innerHTML = state.project.categories.filter((c) => counts.has(c.id))
      .map((c) => `<span class="lg"><span class="ev-dot" style="--c:${safeColor(c.color)}"></span>${esc(c.name)} <b>${counts.get(c.id)}</b></span>`).join('');
  }
  const pitch = pitchSVG();
  // el calor va debajo de las líneas; los puntos encima
  svg.innerHTML = mode === 'heat'
    ? pitch.replace('<g class="p-thirds">', `${body}<g class="p-thirds">`)
    : pitch + body;
  svg.insertAdjacentHTML('beforeend', '<text x="103" y="66.6" class="p-dir">Ataque →</text>');
  $('#mapInfo').textContent = located.length ? info : `${info}. Ubica eventos con la mini-cancha del panel.`;
}

/* ============================================================
 * Línea de tiempo
 * ============================================================ */
const LABEL_W = 140;
const RULER_H = 22;
const ROW_H = 20;

function niceStep(dur, width) {
  const steps = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800];
  for (const s of steps) if ((width / dur) * s >= 70) return s;
  return 3600;
}

function truncate(ctx, text, maxW) {
  if (ctx.measureText(text).width <= maxW) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1);
  return t + '…';
}

function timelineGeom() {
  const cv = $('#timeline');
  const cssW = cv.parentElement.clientWidth;
  const rows = Math.max(1, state.project.categories.length);
  const cssH = RULER_H + rows * ROW_H + 4;
  return { cv, cssW, cssH, tw: Math.max(10, cssW - LABEL_W - 8) };
}

function drawTimeline() {
  const { cv, cssW, cssH, tw } = timelineGeom();
  const dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(cssW * dpr) || cv.height !== Math.round(cssH * dpr)) {
    cv.width = Math.round(cssW * dpr);
    cv.height = Math.round(cssH * dpr);
    cv.style.height = `${cssH}px`;
  }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#0e1a2e';
  ctx.fillRect(0, 0, cssW, cssH);
  ctx.font = '11px "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif';
  ctx.textBaseline = 'middle';

  const cats = state.project.categories;
  cats.forEach((c, i) => {
    const y = RULER_H + i * ROW_H;
    if (i % 2) { ctx.fillStyle = '#112039'; ctx.fillRect(0, y, cssW, ROW_H); }
    ctx.fillStyle = safeColor(c.color);
    ctx.fillRect(6, y + 6, 8, 8);
    ctx.fillStyle = '#c8d5e6';
    ctx.fillText(truncate(ctx, c.name, LABEL_W - 26), 20, y + ROW_H / 2);
  });
  ctx.fillStyle = '#223a5f';
  ctx.fillRect(LABEL_W - 1, 0, 1, cssH);

  const dur = video.duration;
  if (!Number.isFinite(dur) || dur <= 0) {
    ctx.fillStyle = '#6f84a3';
    ctx.fillText('La línea de tiempo aparece al abrir el video', LABEL_W + 10, RULER_H / 2);
    return;
  }
  const x = (t) => LABEL_W + (t / dur) * tw;

  // Regla de tiempo
  const step = niceStep(dur, tw);
  ctx.strokeStyle = '#1a2d4c';
  ctx.lineWidth = 1;
  for (let t = 0; t <= dur; t += step) {
    const xx = Math.round(x(t)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(xx, RULER_H - 6);
    ctx.lineTo(xx, cssH);
    ctx.stroke();
    ctx.fillStyle = '#8ea2bf';
    ctx.fillText(fmt(t), xx + 3, RULER_H / 2 - 1);
  }

  // Eventos
  for (const ev of state.project.events) {
    const i = cats.findIndex((c) => c.id === ev.catId);
    if (i < 0) continue;
    const y = RULER_H + i * ROW_H + 3;
    const x1 = x(ev.start);
    const w = Math.max(3, x(ev.end) - x1);
    ctx.globalAlpha = passesFilter(ev) ? 0.95 : 0.22;
    ctx.fillStyle = safeColor(cats[i].color);
    ctx.fillRect(x1, y, w, ROW_H - 6);
    ctx.globalAlpha = 1;
    if (ev.id === state.selectedId) {
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.strokeRect(x1 - 1, y - 1, w + 2, ROW_H - 4);
      ctx.lineWidth = 1;
    }
  }

  // Eventos en modo duración que están abiertos
  for (const [id, t0] of Object.entries(state.openDurations)) {
    const i = cats.findIndex((c) => c.id === id);
    if (i < 0) continue;
    const y = RULER_H + i * ROW_H + 3;
    const a = Math.min(t0, video.currentTime);
    const b = Math.max(t0, video.currentTime);
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = safeColor(cats[i].color);
    ctx.lineWidth = 2;
    ctx.strokeRect(x(a), y, Math.max(3, x(b) - x(a)), ROW_H - 6);
    ctx.setLineDash([]);
    ctx.lineWidth = 1;
  }

  // Dibujos anclados (telestración)
  for (const tl of teles()) {
    const xx = Math.round(x(tl.t)) + 0.5;
    const on = tl.id === state.teleId;
    ctx.strokeStyle = on ? 'rgba(255,255,255,.55)' : 'rgba(255,225,77,.28)';
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(xx, RULER_H);
    ctx.lineTo(xx, cssH);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = on ? '#ffffff' : '#ffe14d';
    ctx.beginPath();
    ctx.moveTo(xx - 5, RULER_H - 9);
    ctx.lineTo(xx + 5, RULER_H - 9);
    ctx.lineTo(xx, RULER_H - 1);
    ctx.closePath();
    ctx.fill();
  }

  // Cabezal de reproducción
  const px = Math.round(x(video.currentTime)) + 0.5;
  ctx.strokeStyle = '#36C5E8'; // Electric Cyan: cabezal (control de interfaz)
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(px, 0);
  ctx.lineTo(px, cssH);
  ctx.stroke();
  ctx.lineWidth = 1;
}

function onTimelineClick(e) {
  if (!hasVideo()) return;
  const { cv, tw } = timelineGeom();
  const r = cv.getBoundingClientRect();
  const mx = e.clientX - r.left;
  const my = e.clientY - r.top;
  if (mx < LABEL_W) return;
  let t = Math.min(video.duration, Math.max(0, ((mx - LABEL_W) / tw) * video.duration));
  if (my < RULER_H) {
    // clic cerca de un marcador de dibujo: ir exactamente a ese instante
    const tol = (6 / tw) * video.duration;
    const near = teles().filter((tl) => Math.abs(tl.t - t) <= tol).sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t))[0];
    if (near) t = near.t;
  } else {
    const row = Math.floor((my - RULER_H) / ROW_H);
    const c = state.project.categories[row];
    if (c) {
      const tol = (4 / tw) * video.duration;
      const hit = state.project.events.find((ev) => ev.catId === c.id && t >= ev.start - tol && t <= ev.end + tol);
      if (hit) { selectEvent(hit.id, true); scrollSelectedIntoView(); return; }
    }
  }
  cancelQueue();
  stopReverse();
  video.currentTime = t;
  drawTimeline();
}

/* ============================================================
 * Dibujo sobre el video (telestración anclada al tiempo)
 * ============================================================ */
const dc = $('#drawCanvas');

const TOOL_HINTS = {
  pen: 'Arrastra para dibujar a mano alzada',
  arrow: 'Arrastra del inicio al final de la flecha',
  curve: 'Arrastra del inicio al final, mueve el ratón para curvarla y haz clic para fijarla',
  line: 'Arrastra para trazar la línea',
  chain: 'Clic en cada punto · doble clic o Enter para terminar',
  circle: 'Arrastra desde el centro',
  spotlight: 'Arrastra desde la jugadora hacia afuera para el tamaño del foco',
  zone: 'Arrastra para marcar la zona',
};

function sizeDrawCanvas() {
  const r = dc.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  dc.width = Math.max(1, Math.round(r.width * dpr));
  dc.height = Math.max(1, Math.round(r.height * dpr));
  redrawShapes();
}

function updateDrawHint() {
  const h = $('#drawHint');
  if (state.tool === 'none') { h.classList.add('hidden'); return; }
  const tele = teleById(state.teleId);
  const anchor = tele
    ? `Editando el dibujo de ${fmtT(tele.t)}`
    : `Se anclará en ${fmtT(video.currentTime || 0)}`;
  h.textContent = `${TOOL_HINTS[state.tool]} · ${anchor}${settings.autoFreeze ? ` (pausa ${tele ? tele.duration : settings.teleDur} s)` : ''}`;
  h.classList.remove('hidden');
}

function updateTeleUI() {
  const tele = teleById(state.teleId);
  $('#teleDur').value = tele ? tele.duration : settings.teleDur;
  $('#teleInfo').textContent = tele ? `📌 ${fmtT(tele.t)}` : '';
  $('#freezeToggle').classList.toggle('on', settings.autoFreeze);
  $('#freezeToggle').textContent = settings.autoFreeze ? '❄ Auto-pausa: sí' : '❄ Auto-pausa: no';
  updateDrawHint();
}

function setTool(tool) {
  if (tool !== 'none' && !hasVideo()) { toast('Primero abre el video del partido'); return; }
  finishPending();
  if (tool !== 'none') {
    endFreeze(false);
    stopReverse();
    if (!video.paused) video.pause();
  }
  state.tool = tool;
  dc.classList.toggle('active', tool !== 'none');
  $$('.tool').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
  updateDrawHint();
}

function headAt(ctx, tip, ang, L) {
  ctx.beginPath();
  ctx.moveTo(...tip);
  ctx.lineTo(tip[0] - L * Math.cos(ang - 0.45), tip[1] - L * Math.sin(ang - 0.45));
  ctx.lineTo(tip[0] - L * Math.cos(ang + 0.45), tip[1] - L * Math.sin(ang + 0.45));
  ctx.closePath();
  ctx.fill();
}

function drawShape(ctx, s, W, H, scale) {
  const P = s.pts.map(([nx, ny]) => [nx * W, ny * H]);
  if (P.length < 1) return;
  ctx.strokeStyle = s.color;
  ctx.fillStyle = s.color;
  ctx.lineWidth = 4 * scale;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.shadowColor = 'rgba(0,0,0,.7)';
  ctx.shadowBlur = 4 * scale;
  const [a, b] = [P[0], P[P.length - 1]];

  if (s.tool === 'pen') {
    ctx.beginPath();
    ctx.moveTo(...P[0]);
    for (const p of P.slice(1)) ctx.lineTo(...p);
    ctx.stroke();
  } else if (s.tool === 'line' || s.tool === 'arrow') {
    ctx.beginPath();
    ctx.moveTo(...a);
    ctx.lineTo(...b);
    ctx.stroke();
    if (s.tool === 'arrow') headAt(ctx, b, Math.atan2(b[1] - a[1], b[0] - a[0]), 18 * scale);
  } else if (s.tool === 'curve') {
    const c = P[1] || a;
    ctx.beginPath();
    ctx.moveTo(...a);
    ctx.quadraticCurveTo(c[0], c[1], b[0], b[1]);
    ctx.stroke();
    const from = Math.hypot(b[0] - c[0], b[1] - c[1]) > 1 ? c : a;
    headAt(ctx, b, Math.atan2(b[1] - from[1], b[0] - from[0]), 18 * scale);
  } else if (s.tool === 'chain') {
    ctx.beginPath();
    ctx.moveTo(...P[0]);
    for (const p of P.slice(1)) ctx.lineTo(...p);
    ctx.stroke();
    ctx.shadowBlur = 0;
    for (const p of P) {
      ctx.beginPath();
      ctx.arc(p[0], p[1], 6.5 * scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = 2 * scale;
      ctx.strokeStyle = '#fff';
      ctx.stroke();
    }
  } else if (s.tool === 'circle') {
    const rad = Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
    ctx.beginPath();
    // elipse "en perspectiva" (más ancha que alta), como un círculo sobre el césped
    ctx.ellipse(a[0], a[1], rad, rad * 0.45, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (s.tool === 'spotlight') {
    const rad = Math.hypot(b[0] - a[0], b[1] - a[1]);
    ctx.shadowBlur = 0;
    ctx.lineWidth = 2 * scale;
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    ctx.arc(a[0], a[1], rad, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
  } else if (s.tool === 'zone') {
    const x = Math.min(a[0], b[0]);
    const y = Math.min(a[1], b[1]);
    const w = Math.abs(b[0] - a[0]);
    const h = Math.abs(b[1] - a[1]);
    ctx.globalAlpha = 0.25;
    ctx.fillRect(x, y, w, h);
    ctx.globalAlpha = 1;
    ctx.strokeRect(x, y, w, h);
  }
  ctx.shadowBlur = 0;
}

/** Oscurece todo el cuadro menos los círculos de foco (una sola capa para varios focos). */
function drawSpotlightLayer(ctx, spots, W, H) {
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,.58)';
  ctx.fillRect(0, 0, W, H);
  ctx.globalCompositeOperation = 'destination-out';
  for (const s of spots) {
    const [cx, cy] = [s.pts[0][0] * W, s.pts[0][1] * H];
    const e = s.pts[s.pts.length - 1];
    const r = Math.hypot(e[0] * W - cx, e[1] * H - cy);
    if (r < 2) continue;
    const g = ctx.createRadialGradient(cx, cy, r * 0.78, cx, cy, r * 1.04);
    g.addColorStop(0, 'rgba(0,0,0,1)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 1.04, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function redrawShapes() {
  const ctx = dc.getContext('2d');
  const W = dc.width;
  const H = dc.height;
  const scale = window.devicePixelRatio || 1;
  ctx.clearRect(0, 0, W, H);
  const all = state.drawing ? [...state.shapes, state.drawing] : state.shapes;
  const spots = all.filter((s) => s.tool === 'spotlight');
  if (spots.length) drawSpotlightLayer(ctx, spots, W, H);
  for (const s of all) drawShape(ctx, s, W, H, scale);
}

function normPoint(e) {
  const r = dc.getBoundingClientRect();
  return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
}
const ndist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
function autoControl(a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  return [(a[0] + b[0]) / 2 - dy * 0.25, (a[1] + b[1]) / 2 + dx * 0.25];
}

/* ---------- Dibujos anclados ---------- */
function teleAt(t) {
  let best = null;
  for (const x of teles()) {
    const d = Math.abs(x.t - t);
    if (d <= TELE_TOL && (!best || d < Math.abs(best.t - t))) best = x;
  }
  return best;
}

function eventForTime(t) {
  const sel = selectedEvent();
  if (sel && t >= sel.start - 0.05 && t <= sel.end + 0.05) return sel.id;
  const hits = state.project.events.filter((e) => t >= e.start && t <= e.end);
  if (!hits.length) return null;
  hits.sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t));
  return hits[0].id;
}

function showTele(tele) {
  state.teleId = tele.id;
  state.shapes = tele.shapes;
  state.drawing = null;
  redrawShapes();
  updateTeleUI();
  drawTimeline();
}

function hideTele() {
  const had = state.teleId || state.shapes.length || state.drawing;
  state.teleId = null;
  state.shapes = [];
  state.drawing = null;
  if (had) { redrawShapes(); drawTimeline(); }
  updateTeleUI();
}

/** Muestra el dibujo anclado al instante actual (si lo hay) cuando el video está quieto. */
function syncTeleAtTime() {
  if (state.freeze || state.reverse || !video.paused || state.drawing) return;
  const near = teleAt(video.currentTime);
  if (near) { if (near.id !== state.teleId) showTele(near); } else if (state.teleId) hideTele();
  updateDrawHint();
}

function addShape(shape) {
  let tele = teleById(state.teleId);
  if (!tele) {
    const t = round(video.currentTime, 3);
    tele = { id: uid(), t, duration: settings.teleDur, eventId: eventForTime(t), shapes: [] };
    teles().push(tele);
    teles().sort((a, b) => a.t - b.t);
    state.teleId = tele.id;
    state.shapes = tele.shapes;
    const ev = state.project.events.find((e) => e.id === tele.eventId);
    toast(`Dibujo anclado en ${fmtT(t)}${ev ? ` · ${cat(ev.catId)?.name || 'evento'}` : ' · anotación libre'}`);
    renderEventList();
  }
  tele.shapes.push(shape);
  save();
  redrawShapes();
  drawTimeline();
  updateTeleUI();
}

function deleteTele(id) {
  state.project.telestrations = teles().filter((t) => t.id !== id);
  if (state.teleId === id) hideTele();
  save();
  drawTimeline();
  renderEventList();
}

function undoShape() {
  if (state.drawing) { state.drawing = null; redrawShapes(); return; }
  const tele = teleById(state.teleId);
  if (!tele) return;
  tele.shapes.pop();
  if (!tele.shapes.length) deleteTele(tele.id);
  else { save(); redrawShapes(); }
}

function clearTele() {
  const tele = teleById(state.teleId);
  if (!tele) { state.drawing = null; redrawShapes(); return; }
  if (!confirm(`¿Borrar el dibujo de ${fmtT(tele.t)}?`)) return;
  deleteTele(tele.id);
}

function commitDrawing(pts) {
  const d = state.drawing;
  state.drawing = null;
  if (!d) return;
  addShape({ tool: d.tool, color: d.color, pts: (pts || d.pts).map(([x, y]) => [round(x, 4), round(y, 4)]) });
}

function finishChain() {
  const d = state.drawing;
  if (!d || d.tool !== 'chain') return;
  const pts = [];
  for (const p of d.pts.slice(0, -1)) if (!pts.length || ndist(p, pts[pts.length - 1]) > 0.004) pts.push(p);
  if (pts.length >= 2) commitDrawing(pts);
  else { state.drawing = null; redrawShapes(); }
}

/** Cierra el trazo en curso de las herramientas de varios pasos (línea conectada y flecha curva). */
function finishPending() {
  const d = state.drawing;
  if (!d) return;
  if (d.tool === 'chain') finishChain();
  else if (d.tool === 'curve' && d.bend) commitDrawing();
  else { state.drawing = null; redrawShapes(); }
}

dc.addEventListener('pointerdown', (e) => {
  if (state.tool === 'none' || e.button > 0) return;
  e.preventDefault();
  const p = normPoint(e);
  const color = $('#drawColor').value;
  const d = state.drawing;
  if (state.tool === 'chain') {
    if (!d) state.drawing = { tool: 'chain', color, pts: [p, p] };
    else { d.pts[d.pts.length - 1] = p; d.pts.push(p); }
    redrawShapes();
    return;
  }
  if (state.tool === 'curve' && d && d.bend) { d.pts[1] = p; commitDrawing(); return; }
  dc.setPointerCapture(e.pointerId);
  state.drawing = { tool: state.tool, color, pts: state.tool === 'curve' ? [p, p, p] : [p, p], dragging: true };
  redrawShapes();
});
dc.addEventListener('pointermove', (e) => {
  const d = state.drawing;
  if (!d) return;
  const p = normPoint(e);
  if (d.tool === 'chain') d.pts[d.pts.length - 1] = p;
  else if (d.tool === 'curve' && d.bend) d.pts[1] = p;
  else if (!d.dragging) return;
  else if (d.tool === 'curve') { d.pts[2] = p; d.pts[1] = autoControl(d.pts[0], p); }
  else if (d.tool === 'pen') d.pts.push(p);
  else d.pts[1] = p;
  redrawShapes();
});
dc.addEventListener('pointerup', () => {
  const d = state.drawing;
  if (!d || d.tool === 'chain' || !d.dragging) return;
  d.dragging = false;
  const len = ndist(d.pts[0], d.pts[d.pts.length - 1]);
  if ((d.tool === 'pen' && d.pts.length < 3) || (d.tool !== 'pen' && len < 0.006)) {
    state.drawing = null;
    redrawShapes();
    return;
  }
  if (d.tool === 'curve') { d.bend = true; return; } // segundo paso: curvar con el ratón
  commitDrawing();
});
dc.addEventListener('pointercancel', () => {
  if (state.drawing && state.drawing.dragging) { state.drawing = null; redrawShapes(); }
});
dc.addEventListener('dblclick', (e) => { e.preventDefault(); finishChain(); });
dc.addEventListener('contextmenu', (e) => {
  if (state.drawing) { e.preventDefault(); finishPending(); }
});

/* ---------- Pausa táctica (Freeze Frame) ---------- */
function startFreeze(tele) {
  state.freeze = { id: tele.id, t0: performance.now(), dur: tele.duration * 1000, raf: 0 };
  video.pause();
  if (Math.abs(video.currentTime - tele.t) > 0.001) {
    state.freezeSeek = true;
    video.currentTime = tele.t;
  }
  showTele(tele);
  $('#freezeHud').classList.remove('hidden');
  const fill = $('#freezeFill');
  const step = () => {
    const f = state.freeze;
    if (!f) return;
    const k = (performance.now() - f.t0) / f.dur;
    fill.style.width = `${Math.min(100, k * 100)}%`;
    if (k >= 1) endFreeze(true);
    else f.raf = requestAnimationFrame(step);
  };
  step();
}

function endFreeze(resume) {
  if (!state.freeze) return;
  cancelAnimationFrame(state.freeze.raf);
  state.freeze = null;
  $('#freezeHud').classList.add('hidden');
  if (resume) video.play();
}

function checkTelestrations() {
  if (video.paused || state.freeze) return;
  const cur = video.currentTime;
  const prev = state.lastT;
  state.lastT = cur;
  if (state.skipTele) {
    const s = teleById(state.skipTele);
    if (!s || Math.abs(cur - s.t) > 0.25) state.skipTele = null;
  }
  if (!settings.autoFreeze || prev == null || cur < prev || cur - prev > 1.5) return;
  const hit = teles().find((t) => t.t > prev && t.t <= cur + 0.001 && t.id !== state.skipTele);
  if (hit) startFreeze(hit);
}

/* ============================================================
 * Controles del video (incluye J / K / L)
 * ============================================================ */
function togglePlay() {
  if (!hasVideo()) { toast('Primero abre el video del partido'); return; }
  if (state.reverse) { stopReverse(); return; }
  if (video.paused) video.play(); else video.pause();
}

function seekBy(d) {
  if (!hasVideo()) return;
  cancelQueue();
  stopReverse();
  video.currentTime = Math.min(video.duration, Math.max(0, video.currentTime + d));
  drawTimeline();
}

function setRate(r) {
  video.playbackRate = r;
  const sel = $('#speedSelect');
  if ([...sel.options].some((o) => Number(o.value) === r)) sel.value = String(r);
}

function updateShuttle() {
  const ind = $('#shuttleInd');
  if (state.reverse) ind.textContent = `◀◀ ${state.reverse.rate}×`;
  else if (!video.paused && video.playbackRate !== 1) ind.textContent = `▶▶ ${video.playbackRate}×`;
  else ind.textContent = '';
}

function startReverse(rate) {
  if (!hasVideo()) return;
  if (state.reverse) { state.reverse.rate = rate; updateShuttle(); return; }
  cancelQueue();
  endFreeze(false);
  setTool('none');
  if (!video.paused) video.pause();
  hideTele();
  state.reverse = { rate, target: video.currentTime, last: performance.now(), raf: 0 };
  const step = (now) => {
    const r = state.reverse;
    if (!r) return;
    r.target = Math.max(0, r.target - ((now - r.last) / 1000) * r.rate);
    r.last = now;
    if (!video.seeking) video.currentTime = r.target;
    updateTime();
    drawTimeline();
    if (r.target <= 0) { stopReverse(); return; }
    r.raf = requestAnimationFrame(step);
  };
  state.reverse.raf = requestAnimationFrame(step);
  updateShuttle();
}

function stopReverse() {
  if (!state.reverse) return;
  cancelAnimationFrame(state.reverse.raf);
  state.reverse = null;
  updateShuttle();
  if (!video.seeking) syncTeleAtTime();
}

function shuttleForward() {
  if (!hasVideo()) { toast('Primero abre el video del partido'); return; }
  if (state.reverse) { stopReverse(); setRate(1); video.play(); return; }
  if (video.paused) { setRate(1); video.play(); return; }
  const next = FWD_RATES.find((r) => r > video.playbackRate + 0.01);
  setRate(next ?? FWD_RATES[FWD_RATES.length - 1]);
}

function shuttleBack() {
  if (!hasVideo()) { toast('Primero abre el video del partido'); return; }
  if (!video.paused && video.playbackRate > 1.01) {
    // reproduciendo rápido hacia adelante: primero se frena
    setRate([...FWD_RATES].reverse().find((r) => r < video.playbackRate - 0.01) ?? 1);
    return;
  }
  if (state.reverse) {
    const next = REV_RATES.find((r) => r > state.reverse.rate);
    startReverse(next ?? REV_RATES[REV_RATES.length - 1]);
    return;
  }
  startReverse(1);
}

function shuttleStop() {
  stopReverse();
  endFreeze(false);
  if (!video.paused) video.pause();
}

function updateTime() {
  $('#timeDisplay').textContent = `${fmt(video.currentTime)} / ${fmt(video.duration)}`;
}

let rafId = null;
function tick() {
  checkClipEnd();
  checkTelestrations();
  updateTime();
  drawTimeline();
  rafId = video.paused ? null : requestAnimationFrame(tick);
}

function openVideoFile(file, handle = null) {
  if (!file) return;
  if (video.currentSrc && video.currentSrc.startsWith('blob:')) URL.revokeObjectURL(video.currentSrc);
  cancelQueue();
  endFreeze(false);
  stopReverse();
  hideTele();
  state.openDurations = {};
  state.videoName = file.name;
  state.videoHandle = handle;
  if (handle) rememberHandle(handle);
  $('#reconnectBtn').classList.add('hidden');
  const prev = state.project.videoName;
  if (state.project.events.length && prev && prev !== file.name) {
    toast(`Ojo: este análisis se hizo con "${prev}"`);
  }
  state.project.videoName = file.name;
  save();
  video.src = URL.createObjectURL(file);
  video.playbackRate = Number($('#speedSelect').value);
}

video.addEventListener('loadedmetadata', () => {
  $('#videoEmpty').classList.add('hidden');
  updateTime();
  sizeDrawCanvas();
  drawTimeline();
  syncTeleAtTime();
});
video.addEventListener('error', () => {
  if (!video.currentSrc) return;
  $('#videoEmpty').classList.remove('hidden');
  $('#videoHint').textContent = 'El navegador no puede reproducir este archivo. Conviértelo a MP4 (H.264).';
  toast('No se pudo reproducir el video. Prueba con MP4 (H.264).');
});
video.addEventListener('play', () => {
  $('#playBtn').textContent = '❚❚';
  if (state.freeze) endFreeze(false); // el usuario reanudó antes de tiempo
  stopReverse();
  if (state.tool !== 'none') setTool('none'); // cierra (y guarda) un trazo a medias
  // no volver a congelar en el dibujo que ya se estaba viendo
  state.skipTele = state.noSkip ? null : state.teleId;
  state.noSkip = false;
  state.lastT = video.currentTime - 0.001;
  hideTele();
  updateShuttle();
  if (!rafId) rafId = requestAnimationFrame(tick);
});
video.addEventListener('pause', () => {
  $('#playBtn').textContent = '▶';
  updateTime();
  updateShuttle();
  drawTimeline();
});
video.addEventListener('seeking', () => {
  if (state.freezeSeek) { state.freezeSeek = false; return; }
  state.skipTele = null;
  endFreeze(false);
});
video.addEventListener('seeked', () => { updateTime(); drawTimeline(); syncTeleAtTime(); });
video.addEventListener('timeupdate', () => { if (video.paused) updateTime(); });
video.addEventListener('ratechange', updateShuttle);

/* ============================================================
 * Reconexión rápida del video (File System Access API + IndexedDB)
 * ============================================================ */
const supportsFS = 'showOpenFilePicker' in window && window.isSecureContext !== false && window.self === window.top;

let idbPromise = null;
function idb() {
  if (!idbPromise) {
    idbPromise = new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) { reject(new Error('IndexedDB no disponible')); return; }
      const r = indexedDB.open('canchatag', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('handles');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  return idbPromise;
}
async function idbGet(key) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const rq = db.transaction('handles').objectStore('handles').get(key);
    rq.onsuccess = () => resolve(rq.result);
    rq.onerror = () => reject(rq.error);
  });
}
async function idbSet(key, value) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('handles', 'readwrite');
    tx.objectStore('handles').put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function rememberHandle(handle) {
  try {
    await idbSet(`project:${state.project.id}`, handle);
    await idbSet('last', handle);
  } catch (err) {
    console.warn('No se pudo recordar el video', err);
  }
}

async function loadFromHandle(handle, msg) {
  try {
    const file = await handle.getFile();
    openVideoFile(file, handle);
    if (msg) toast(msg);
  } catch (err) {
    console.warn(err);
    $('#reconnectBtn').classList.add('hidden');
    toast('No se encontró el video (¿se movió o se renombró?). Ábrelo de nuevo.');
  }
}

async function checkReconnect() {
  const btn = $('#reconnectBtn');
  btn.classList.add('hidden');
  state.pendingHandle = null;
  if (!supportsFS || (hasVideo() && state.videoName === state.project.videoName)) return;
  try {
    let h = await idbGet(`project:${state.project.id}`);
    if (!h) {
      const last = await idbGet('last');
      if (last && (!state.project.videoName || last.name === state.project.videoName)) h = last;
    }
    if (!h) return;
    state.pendingHandle = h;
    if ((await h.queryPermission({ mode: 'read' })) === 'granted') {
      await loadFromHandle(h, `Video reconectado: ${h.name}`);
      return;
    }
    btn.textContent = `↻ Reconectar "${h.name}"`;
    btn.classList.remove('hidden');
  } catch (err) {
    console.warn('No se pudo comprobar el último video', err);
  }
}

async function reconnect() {
  const h = state.pendingHandle;
  if (!h) return;
  try {
    let perm = await h.queryPermission({ mode: 'read' });
    if (perm !== 'granted') perm = await h.requestPermission({ mode: 'read' });
    if (perm === 'granted') await loadFromHandle(h, `Video reconectado: ${h.name}`);
    else toast('Sin permiso no se puede abrir el video. Usa "Abrir video".');
  } catch (err) {
    console.warn(err);
    toast('No se pudo reconectar. Usa "Abrir video".');
  }
}

async function pickVideo() {
  if (!supportsFS) { $('#videoInput').click(); return; }
  try {
    const [h] = await window.showOpenFilePicker({
      id: 'canchatag-video',
      types: [{ description: 'Video', accept: { 'video/*': ['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi', '.ogv'] } }],
    });
    await loadFromHandle(h);
  } catch (err) {
    if (err.name !== 'AbortError') { console.warn(err); $('#videoInput').click(); }
  }
}

/* ============================================================
 * Archivos: proyecto, CSV y panel
 * ============================================================ */
async function saveProjectFile() {
  state.project.name = $('#projectName').value.trim() || 'Partido sin nombre';
  try {
    if (await download(`${slug(state.project.name)}.json`, JSON.stringify(state.project, null, 2), 'application/json')) toast('Proyecto guardado');
  } catch (err) { toast(`No se pudo guardar: ${err}`); }
}

function readJsonFile(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      try { resolve(JSON.parse(r.result)); } catch { reject(new Error('El archivo no es un JSON válido')); }
    };
    r.onerror = () => reject(new Error('No se pudo leer el archivo'));
    r.readAsText(file);
  });
}

function resetViewState() {
  state.selectedId = null;
  state.openDurations = {};
  state.filters = { mode: 'and', conds: [] };
  cancelQueue();
  endFreeze(false);
  stopReverse();
  setTool('none');
  hideTele();
}

async function openProjectFile(file) {
  if (!file) return;
  if (state.project.events.length && !confirm('Se reemplazará el análisis actual por el del archivo. ¿Continuar?')) return;
  try {
    const p = normalizeProject(await readJsonFile(file));
    resetViewState();
    state.project = p;
    $('#projectName').value = p.name;
    commit();
    syncTeleAtTime();
    if (p.videoName && p.videoName !== state.videoName) {
      toast(`Proyecto abierto. Ahora abre el video: ${p.videoName}`);
      if (!hasVideo()) $('#videoHint').textContent = `Abre el video "${p.videoName}" para continuar.`;
      checkReconnect();
    } else {
      toast('Proyecto abierto');
      if (state.videoHandle) rememberHandle(state.videoHandle);
    }
  } catch (err) {
    toast(err.message);
  }
}

async function exportCsv() {
  const evs = state.project.events;
  if (!evs.length) { toast('No hay eventos para exportar'); return; }
  const g = [...groups().keys()];
  const cell = (v) => {
    const s = String(v ?? '');
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const dec = (t) => (t == null ? '' : t.toFixed(1).replace('.', ','));
  const teleCount = {};
  for (const t of teles()) if (t.eventId) teleCount[t.eventId] = (teleCount[t.eventId] || 0) + 1;
  const header = ['N', 'Evento', 'Inicio', 'Fin', 'Inicio (s)', 'Fin (s)', 'Duración (s)', ...g,
    'X', 'Y', 'X destino', 'Y destino', 'Dibujos', 'Nota'];
  const rows = evs.map((ev, i) => {
    const c = cat(ev.catId);
    const ds = ev.descriptors.map(desc).filter(Boolean);
    return [
      i + 1, c ? c.name : '', fmt(ev.start), fmt(ev.end), dec(ev.start), dec(ev.end), dec(ev.end - ev.start),
      ...g.map((name) => ds.filter((d) => d.group === name).map((d) => d.name).join(' | ')),
      dec(ev.loc?.x), dec(ev.loc?.y), dec(ev.loc?.x2), dec(ev.loc?.y2), teleCount[ev.id] || 0,
      ev.note,
    ];
  });
  // Separador ";" y BOM para que Excel en español lo abra bien
  const csv = '﻿' + [header, ...rows].map((r) => r.map(cell).join(';')).join('\r\n');
  try {
    if (await download(`${slug(state.project.name)}_eventos.csv`, csv, 'text/csv;charset=utf-8')) toast('CSV guardado');
  } catch (err) { toast(`No se pudo guardar: ${err}`); }
}

/* ============================================================
 * Editor del panel
 * ============================================================ */
let draft = null;

function openPanelEditor() {
  draft = JSON.parse(JSON.stringify({
    categories: state.project.categories,
    descriptors: state.project.descriptors,
  }));
  $('#panelError').textContent = '';
  renderEditor();
  $('#panelDialog').showModal();
}

function renderEditor() {
  $('#catRows').innerHTML = draft.categories.map((c, i) => `
    <tr data-kind="cat" data-i="${i}">
      <td><input type="text" data-f="name" value="${esc(c.name)}" placeholder="Nombre"></td>
      <td><input type="color" data-f="color" value="${safeColor(c.color)}"></td>
      <td><input type="text" class="key" data-f="key" maxlength="1" value="${esc(c.key)}"></td>
      <td><input type="number" data-f="pre" min="0" step="1" value="${c.pre}"></td>
      <td><input type="number" data-f="post" min="0" step="1" value="${c.post}"></td>
      <td><select data-f="mode">
        <option value="instant"${c.mode === 'instant' ? ' selected' : ''}>Clic</option>
        <option value="duration"${c.mode === 'duration' ? ' selected' : ''}>Duración</option>
      </select></td>
      <td><button type="button" class="del" data-del title="Quitar">✕</button></td>
    </tr>`).join('');
  $('#descRows').innerHTML = draft.descriptors.map((d, i) => `
    <tr data-kind="desc" data-i="${i}">
      <td><input type="text" data-f="group" value="${esc(d.group)}" placeholder="Grupo (ej. Zona)"></td>
      <td><input type="text" data-f="name" value="${esc(d.name)}" placeholder="Nombre"></td>
      <td><input type="text" class="key" data-f="key" maxlength="1" value="${esc(d.key)}"></td>
      <td><button type="button" class="del" data-del title="Quitar">✕</button></td>
    </tr>`).join('');
}

function editorInput(e) {
  const tr = e.target.closest('tr[data-kind]');
  const f = e.target.dataset.f;
  if (!tr || !f) return;
  const list = tr.dataset.kind === 'cat' ? draft.categories : draft.descriptors;
  const item = list[Number(tr.dataset.i)];
  let v = e.target.value;
  if (f === 'pre' || f === 'post') v = Math.max(0, num(v, 0));
  if (f === 'key') {
    const raw = cleanKey(v);
    v = panelKey(v);
    $('#panelError').textContent = raw && !v ? `La tecla "${raw.toUpperCase()}" está reservada para J / K / L (reproducción).` : '';
    e.target.value = v;
  }
  item[f] = v;
}

function savePanel() {
  const err = $('#panelError');
  const cats = draft.categories
    .map((c) => ({ ...c, name: String(c.name).trim(), key: panelKey(c.key) }))
    .filter((c) => c.name);
  const descs = draft.descriptors
    .map((d) => ({ ...d, name: String(d.name).trim(), group: String(d.group).trim() || 'General', key: panelKey(d.key) }))
    .filter((d) => d.name);

  const keys = [...cats, ...descs].map((x) => x.key).filter(Boolean);
  const dup = keys.find((k, i) => keys.indexOf(k) !== i);
  if (dup) { err.textContent = `La tecla "${dup.toUpperCase()}" está repetida. Cada tecla debe ser única.`; return; }

  const catIds = new Set(cats.map((c) => c.id));
  const lost = state.project.events.filter((e) => !catIds.has(e.catId)).length;
  if (lost && !confirm(`Se borrarán ${lost} evento(s) de categorías que quitaste. ¿Continuar?`)) return;

  const descIds = new Set(descs.map((d) => d.id));
  state.project.categories = cats;
  state.project.descriptors = descs;
  state.project.events = state.project.events
    .filter((e) => catIds.has(e.catId))
    .map((e) => ({ ...e, descriptors: e.descriptors.filter((id) => descIds.has(id)) }));
  const evIds = new Set(state.project.events.map((e) => e.id));
  for (const t of teles()) if (t.eventId && !evIds.has(t.eventId)) t.eventId = null;
  for (const id of Object.keys(state.openDurations)) if (!catIds.has(id)) delete state.openDurations[id];
  if (state.selectedId && !selectedEvent()) state.selectedId = null;
  $('#panelDialog').close();
  commit();
  toast('Panel guardado');
}

/* ============================================================
 * Eventos de la interfaz
 * ============================================================ */
$('#openVideoBtn').addEventListener('click', pickVideo);
$('#reconnectBtn').addEventListener('click', reconnect);
$('#videoInput').addEventListener('change', (e) => { openVideoFile(e.target.files[0]); e.target.value = ''; });
$('#projectInput').addEventListener('change', (e) => { openProjectFile(e.target.files[0]); e.target.value = ''; });
$('#saveProjectBtn').addEventListener('click', saveProjectFile);
$('#exportCsvBtn').addEventListener('click', exportCsv);
$('#helpBtn').addEventListener('click', () => $('#helpDialog').showModal());
$('#newProjectBtn').addEventListener('click', () => {
  if (state.project.events.length &&
    !confirm('¿Empezar un partido nuevo con el mismo panel? Los eventos y dibujos actuales se borrarán de aquí (guarda el proyecto antes si lo necesitas).')) return;
  resetViewState();
  state.project = newProject({ categories: state.project.categories, descriptors: state.project.descriptors });
  state.project.videoName = state.videoName;
  if (state.videoHandle) rememberHandle(state.videoHandle);
  $('#projectName').value = state.project.name;
  commit();
});
$('#projectName').addEventListener('input', (e) => { state.project.name = e.target.value; save(); });

$('#playBtn').addEventListener('click', togglePlay);
$('#back5').addEventListener('click', () => seekBy(-5));
$('#fwd5').addEventListener('click', () => seekBy(5));
$('#frameBack').addEventListener('click', () => { video.pause(); seekBy(-FRAME); });
$('#frameFwd').addEventListener('click', () => { video.pause(); seekBy(FRAME); });
$('#speedSelect').addEventListener('change', (e) => { video.playbackRate = Number(e.target.value); });

$$('.tool').forEach((b) => b.addEventListener('click', () => setTool(state.tool === b.dataset.tool ? 'none' : b.dataset.tool)));
$('#undoDraw').addEventListener('click', undoShape);
$('#clearDraw').addEventListener('click', clearTele);
$('#teleDur').addEventListener('change', (e) => {
  const v = clamp(num(e.target.value, 3), 0.5, 60);
  e.target.value = v;
  settings.teleDur = v;
  saveSettings();
  const tele = teleById(state.teleId);
  if (tele) { tele.duration = v; save(); }
  updateDrawHint();
});
$('#freezeToggle').addEventListener('click', () => {
  settings.autoFreeze = !settings.autoFreeze;
  saveSettings();
  updateTeleUI();
  toast(settings.autoFreeze ? 'El video se congelará en cada dibujo' : 'Los dibujos ya no pausan el video');
});

$('#prevClip').addEventListener('click', () => stepClip(-1));
$('#nextClip').addEventListener('click', () => stepClip(1));
$('#stopClips').addEventListener('click', stopQueue);
$('#playFilteredBtn').addEventListener('click', () => playQueue(filteredEvents().map((e) => e.id)));

$('#timeline').addEventListener('click', onTimelineClick);

// Mini-cancha
const mini = $('#miniPitch');
mini.addEventListener('pointerdown', onMiniDown);
mini.addEventListener('pointermove', onMiniMove);
mini.addEventListener('pointerup', onMiniUp);
mini.addEventListener('pointercancel', () => { state.miniDrag = null; renderMiniPitch(); });
$('#clearLoc').addEventListener('click', () => {
  const ev = selectedEvent();
  if (!ev || !ev.loc) return;
  ev.loc = null;
  commit();
});
$('#autoZone').addEventListener('change', (e) => { settings.autoZone = e.target.checked; saveSettings(); });

// Mapa
$('#mapMode').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-mode]');
  if (!b) return;
  settings.mapMode = b.dataset.mode;
  saveSettings();
  renderMap();
});
$('#mapSource').addEventListener('change', (e) => { settings.mapSource = e.target.value; saveSettings(); renderMap(); });
$('#bigPitch').addEventListener('click', (e) => {
  const g = e.target.closest('[data-id]');
  if (g) { selectEvent(g.dataset.id, true); scrollSelectedIntoView(); }
});

// Pestañas y filtros
$$('.tab').forEach((t) => t.addEventListener('click', () => showTab(t.dataset.tab)));
$('#filterAdd').addEventListener('change', (e) => {
  const v = e.target.value;
  e.target.value = '';
  const i = v.indexOf(':');
  if (i < 0) return;
  state.filters.conds.push({ type: v.slice(0, i), id: v.slice(i + 1) });
  refreshFiltered();
});
$('#filterChips').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-i]');
  if (!b) return;
  state.filters.conds.splice(Number(b.dataset.i), 1);
  refreshFiltered();
});
$('#filterMode').addEventListener('click', () => {
  state.filters.mode = state.filters.mode === 'and' ? 'or' : 'and';
  refreshFiltered();
});
$('#clearFilters').addEventListener('click', () => {
  state.filters.conds = [];
  refreshFiltered();
});
$('#matrix').addEventListener('click', (e) => {
  const td = e.target.closest('td.hit');
  if (!td) return;
  state.filters = { mode: 'and', conds: [{ type: 'cat', id: td.dataset.c }, ...(td.dataset.d ? [{ type: 'desc', id: td.dataset.d }] : [])] };
  refreshFiltered();
  showTab('list');
});

// Editor del panel
$('#editPanelBtn').addEventListener('click', openPanelEditor);
$('#panelForm').addEventListener('input', editorInput);
$('#panelForm').addEventListener('change', editorInput);
$('#panelForm').addEventListener('click', (e) => {
  const del = e.target.closest('[data-del]');
  if (!del) return;
  const tr = del.closest('tr[data-kind]');
  (tr.dataset.kind === 'cat' ? draft.categories : draft.descriptors).splice(Number(tr.dataset.i), 1);
  renderEditor();
});
$('#addCat').addEventListener('click', () => {
  draft.categories.push({ id: uid(), name: 'Nuevo evento', color: '#64748b', key: '', pre: 5, post: 5, mode: 'instant' });
  renderEditor();
  $('#catRows tr:last-child input').select();
});
$('#addDesc').addEventListener('click', () => {
  const last = draft.descriptors[draft.descriptors.length - 1];
  draft.descriptors.push({ id: uid(), group: last ? last.group : 'General', name: 'Nuevo', key: '' });
  renderEditor();
  $('#descRows tr:last-child input[data-f="name"]').select();
});
$('#resetPanel').addEventListener('click', () => {
  if (!confirm('¿Reemplazar el panel por la plantilla de fútbol? Los eventos ya etiquetados se borrarán al guardar.')) return;
  draft = defaultPanel();
  renderEditor();
});
$('#savePanel').addEventListener('click', savePanel);
$('#exportPanel').addEventListener('click', () => {
  download('panel_tropsiq.json', JSON.stringify({ ...draft, events: [], name: 'Panel', version: 2 }, null, 2), 'application/json')
    .catch((err) => { $('#panelError').textContent = `No se pudo guardar: ${err}`; });
});
$('#importPanel').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const p = normalizeProject({ events: [], ...(await readJsonFile(file)) });
    draft = { categories: p.categories, descriptors: p.descriptors };
    renderEditor();
    $('#panelError').textContent = 'Panel importado. Pulsa "Guardar panel" para aplicarlo.';
  } catch (err) {
    $('#panelError').textContent = err.message;
  }
});

// Arrastrar y soltar un video o un proyecto sobre la ventana
window.addEventListener('dragover', (e) => {
  if (!e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return;
  e.preventDefault();
  document.body.classList.add('dropping');
});
window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
window.addEventListener('drop', (e) => {
  document.body.classList.remove('dropping');
  if (e.dataTransfer && !$('dialog[open]') && typeof trackingHandleDrop === 'function' && trackingHandleDrop(e.dataTransfer)) {
    e.preventDefault();
    return;
  }
  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  e.preventDefault();
  if ($('dialog[open]')) return;
  if (/\.json$/i.test(file.name) || file.type === 'application/json') { openProjectFile(file); return; }
  if (!file.type.startsWith('video/') && !/\.(mp4|m4v|mov|webm|mkv|avi|ogv)$/i.test(file.name)) {
    toast('Arrastra un video o un proyecto .json');
    return;
  }
  // El "handle" hay que pedirlo antes de cualquier espera, o el navegador lo descarta.
  const item = [...e.dataTransfer.items].find((i) => i.kind === 'file');
  const hp = item && typeof item.getAsFileSystemHandle === 'function' ? item.getAsFileSystemHandle() : null;
  openVideoFile(file);
  if (hp) {
    hp.then((h) => { if (h && h.kind === 'file') { state.videoHandle = h; rememberHandle(h); } }).catch(() => {});
  }
});

// Atajos de teclado
document.addEventListener('keydown', (e) => {
  if ($('dialog[open]')) return;
  if (e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;

  if (e.key === ' ') {
    e.preventDefault();
    if (document.activeElement instanceof HTMLButtonElement) document.activeElement.blur();
    togglePlay();
    return;
  }
  if (e.key === 'Enter' && state.drawing) { e.preventDefault(); finishPending(); return; }
  if (e.key === 'ArrowLeft') { e.preventDefault(); if (e.shiftKey) video.pause(); seekBy(e.shiftKey ? -FRAME : -5); return; }
  if (e.key === 'ArrowRight') { e.preventDefault(); if (e.shiftKey) video.pause(); seekBy(e.shiftKey ? FRAME : 5); return; }
  if (e.key === 'Escape') {
    if (state.drawing) { state.drawing = null; redrawShapes(); } else setTool('none');
    return;
  }
  if (e.key === 'Delete') {
    if (state.tool !== 'none' && state.teleId) clearTele();
    else if (state.selectedId) deleteEvent(state.selectedId);
    return;
  }
  if (e.key === '?') { $('#helpDialog').showModal(); return; }

  const k = e.key.toLowerCase();
  if (k.length !== 1 || e.repeat && !'jl'.includes(k)) return;
  // J / K / L: reservadas para la reproducción (no se pueden asignar en el panel)
  if (k === 'j') { e.preventDefault(); shuttleBack(); return; }
  if (k === 'k') { e.preventDefault(); shuttleStop(); return; }
  if (k === 'l') { e.preventDefault(); shuttleForward(); return; }
  const c = state.project.categories.find((x) => x.key === k);
  if (c) { e.preventDefault(); tagCategory(c.id); return; }
  const d = state.project.descriptors.find((x) => x.key === k);
  if (d) { e.preventDefault(); toggleDescriptor(d.id); }
});

// Ajustes de tamaño
new ResizeObserver(() => { sizeDrawCanvas(); drawTimeline(); }).observe($('#videoWrap'));
window.addEventListener('resize', drawTimeline);

/* ============================================================
 * Inicio
 * ============================================================ */
$('#projectName').value = state.project.name;
$('#autoZone').checked = settings.autoZone;
if (state.project.events.length && state.project.videoName) {
  $('#videoHint').textContent = `Tu análisis anterior sigue aquí. Vuelve a abrir el video "${state.project.videoName}".`;
}
save(); // guarda el id y el formato nuevo si el proyecto venía de la versión 1
updateTeleUI();
renderAll();
checkReconnect();

/* ============================================================
 * Programa de escritorio: versión y actualizaciones automáticas
 * ============================================================ */
async function setupDesktop() {
  if (!TAURI) return;
  document.body.classList.add('desktop');
  try {
    const v = await TAURI.app.getVersion();
    $('#appVersion').textContent = `Versión ${v}`;
  } catch { /* sin versión */ }
  try {
    const update = await TAURI.updater.check();
    if (!update) return;
    const btn = $('#updateBtn');
    btn.textContent = `⬆ Actualizar a ${update.version}`;
    btn.title = update.body || 'Hay una versión nueva de TROPSIQ';
    btn.classList.remove('hidden');
    toast(`Hay una versión nueva: ${update.version}`);
    btn.addEventListener('click', async () => {
      if (!confirm(`Se instalará TROPSIQ ${update.version} y el programa se reiniciará. Tu análisis está guardado. ¿Continuar?`)) return;
      save();
      btn.disabled = true;
      btn.textContent = 'Descargando…';
      try {
        await update.downloadAndInstall();
        await TAURI.process.relaunch();
      } catch (err) {
        btn.disabled = false;
        btn.textContent = `⬆ Actualizar a ${update.version}`;
        toast(`No se pudo actualizar: ${err}`);
      }
    }, { once: false });
  } catch (err) {
    console.warn('No se pudo buscar actualizaciones', err); // sin internet: se intenta la próxima vez
  }
}
setupDesktop();
