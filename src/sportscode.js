'use strict';
/*
 * TROPSIQ — intercambio con Hudl Sportscode (XML de instancias).
 *
 *   <file>
 *     <ALL_INSTANCES>
 *       <instance>
 *         <ID>1</ID> <start>12.4</start> <end>22.4</end>
 *         <code>Pérdida</code>                                   evento (categoría del panel)
 *         <label><group>Zona</group><text>Ofensiva</text></label> descriptor (grupo → group)
 *         <free_text>nota</free_text>                            información adicional
 *         <pos_x>62.5</pos_x><pos_y>30</pos_y>                    ubicación (0–100, ataque →)
 *       </instance>
 *     </ALL_INSTANCES>
 *     <ROWS><row><code>Pérdida</code><R>..</R><G>..</G><B>..</B></row></ROWS>
 *   </file>
 *
 * Lo que Sportscode no tiene (destino del pase, origen del evento) va en etiquetas del
 * grupo "TROPSIQ", que TROPSIQ vuelve a leer al importar. Los dibujos no se exportan.
 */

const SC_META = 'TROPSIQ';

const xmlEsc = (s) => String(s ?? '').replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]))
  // caracteres de control no permitidos en XML 1.0
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
const secs = (t) => (Math.round(t * 100) / 100).toFixed(2);

/** Exporta eventos (todos o una lista) como XML de Sportscode. */
async function exportSportscode(evs = state.project.events, label = '') {
  if (!evs.length) { toast('No hay eventos para exportar'); return; }
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<file>', '  <SORT_INFO><sort_type>sort order</sort_type></SORT_INFO>', '  <ALL_INSTANCES>'];
  const sorted = [...evs].sort((a, b) => a.start - b.start);
  sorted.forEach((ev, i) => {
    const c = cat(ev.catId);
    if (!c) return;
    lines.push('    <instance>');
    lines.push(`      <ID>${i + 1}</ID>`);
    lines.push(`      <start>${secs(ev.start)}</start>`);
    lines.push(`      <end>${secs(ev.end)}</end>`);
    lines.push(`      <code>${xmlEsc(c.name)}</code>`);
    for (const d of ev.descriptors.map(desc).filter(Boolean)) {
      lines.push(`      <label><group>${xmlEsc(d.group)}</group><text>${xmlEsc(d.name)}</text></label>`);
    }
    if (ev.loc?.x2 != null) lines.push(`      <label><group>${SC_META}</group><text>Destino ${ev.loc.x2};${ev.loc.y2}</text></label>`);
    if (ev.source === 'tracker') lines.push(`      <label><group>${SC_META}</group><text>Origen tracking</text></label>`);
    if (ev.note) lines.push(`      <free_text>${xmlEsc(ev.note)}</free_text>`);
    if (ev.loc) lines.push(`      <pos_x>${ev.loc.x}</pos_x>`, `      <pos_y>${ev.loc.y}</pos_y>`);
    lines.push('    </instance>');
  });
  lines.push('  </ALL_INSTANCES>', '  <ROWS>');
  const used = new Set(sorted.map((e) => e.catId));
  for (const c of state.project.categories.filter((x) => used.has(x.id))) {
    const n = parseInt(safeColor(c.color).slice(1), 16);
    // Sportscode guarda el color en 16 bits por canal (0–65535)
    const ch = (v) => String(v * 257);
    lines.push(`    <row><code>${xmlEsc(c.name)}</code><R>${ch(n >> 16)}</R><G>${ch((n >> 8) & 255)}</G><B>${ch(n & 255)}</B></row>`);
  }
  lines.push('  </ROWS>', '</file>', '');
  const name = `${slug(state.project.name)}${label ? `_${slug(label)}` : ''}_sportscode.xml`;
  try {
    if (await download(name, lines.join('\n'), 'application/xml')) toast(`XML de Sportscode guardado (${sorted.length} instancias)`);
  } catch (err) { toast(`No se pudo guardar: ${err}`); }
}

/* ---------- Importación ---------- */
const childText = (node, tag) => {
  for (const ch of node.children) if (ch.tagName.toLowerCase() === tag.toLowerCase()) return ch.textContent.trim();
  return null;
};
const childrenOf = (node, tag) => [...node.children].filter((ch) => ch.tagName.toLowerCase() === tag.toLowerCase());
/** Número de una etiqueta hija; NaN si falta o está vacía (Number('') sería 0). */
const numText = (node, tag) => {
  const s = (childText(node, tag) || '').trim().replace(',', '.');
  return s ? Number(s) : NaN;
};

/**
 * Lee y valida un XML de Sportscode. Devuelve { instances, rows, problems } o lanza un Error
 * con un mensaje claro si la estructura no es compatible.
 */
function parseSportscode(text) {
  if (!text.trim()) throw new Error('El archivo está vacío');
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const perr = doc.getElementsByTagName('parsererror')[0];
  if (perr) {
    // Chromium envuelve el error con textos fijos ("This page contains…"); se muestra solo la línea útil
    const raw = (perr.querySelector('div') || perr).textContent.replace(/\s+/g, ' ').trim();
    throw new Error(`El XML está mal formado: ${raw.slice(0, 140)}`);
  }
  const root = doc.documentElement;
  if (root.tagName.toLowerCase() !== 'file') {
    throw new Error(`No es un XML de Sportscode: la raíz es <${root.tagName}> y debería ser <file>`);
  }
  const all = childrenOf(root, 'ALL_INSTANCES')[0];
  if (!all) throw new Error('No es un XML de Sportscode: falta <ALL_INSTANCES>');
  const nodes = childrenOf(all, 'instance');
  if (!nodes.length) throw new Error('El XML no tiene ninguna <instance>');

  const problems = { noCode: 0, badTime: 0, swapped: 0 };
  const instances = [];
  for (const n of nodes) {
    const code = childText(n, 'code');
    const start = numText(n, 'start');
    const end = numText(n, 'end');
    if (!code) { problems.noCode++; continue; }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < 0) { problems.badTime++; continue; }
    const labels = childrenOf(n, 'label').map((l) => ({ group: childText(l, 'group') || '', text: childText(l, 'text') || '' })).filter((l) => l.text);
    const notes = [childText(n, 'free_text'), ...childrenOf(n, 'text').map((t) => t.textContent.trim())].filter(Boolean);
    const px = numText(n, 'pos_x');
    const py = numText(n, 'pos_y');
    if (end < start) problems.swapped++;
    instances.push({
      id: childText(n, 'ID') || '',
      code,
      start: Math.min(start, end),
      end: Math.max(start, end, Math.min(start, end) + 0.04),
      labels,
      note: notes.join(' · '),
      pos: Number.isFinite(px) && Number.isFinite(py) && px >= 0 && px <= 100 && py >= 0 && py <= 100 ? { x: px, y: py } : null,
    });
  }
  const rows = new Map();
  const rowsNode = childrenOf(root, 'ROWS')[0];
  if (rowsNode) {
    for (const r of childrenOf(rowsNode, 'row')) {
      const code = childText(r, 'code');
      const rgb = ['R', 'G', 'B'].map((k) => numText(r, k));
      if (!code || rgb.some((v) => !Number.isFinite(v))) continue;
      const big = rgb.some((v) => v > 255); // 16 bits por canal (Sportscode) u 8 bits
      const hex = `#${rgb.map((v) => clamp(Math.round(big ? v / 257 : v), 0, 255).toString(16).padStart(2, '0')).join('')}`;
      rows.set(fold(code), hex);
    }
  }
  if (!instances.length) {
    throw new Error(`Ninguna instancia es válida (${problems.noCode} sin <code>, ${problems.badTime} con tiempos no válidos)`);
  }
  return { instances, rows, problems };
}

const PALETTE = ['#36C5E8', '#65D6A2', '#F5A524', '#F2555A', '#A78BFA', '#F472B6', '#2563eb', '#ca8a04', '#0891b2', '#16a34a'];

async function importSportscodeFile(file) {
  let parsed;
  try {
    parsed = parseSportscode(await file.text());
  } catch (err) {
    toast(`No se pudo importar "${file.name}": ${err.message}`);
    return;
  }
  const { instances, rows, problems } = parsed;
  const p = state.project;

  // Planificación (sin tocar el proyecto hasta confirmar)
  const catByName = new Map(p.categories.map((c) => [fold(c.name), c]));
  const descByKey = new Map(p.descriptors.map((d) => [`${fold(d.group)}|${fold(d.name)}`, d]));
  const newCats = new Map();
  const newDescs = new Map();
  const planned = [];
  let dupes = 0;
  for (const it of instances) {
    const ck = fold(it.code);
    if (!catByName.has(ck) && !newCats.has(ck)) {
      newCats.set(ck, { id: uid(), name: it.code.slice(0, 60), color: rows.get(ck) || PALETTE[(p.categories.length + newCats.size) % PALETTE.length], key: '', pre: 5, post: 5, mode: 'instant' });
    }
    const c = catByName.get(ck) || newCats.get(ck);
    // mismo evento en el mismo tramo: ya estaba (permite reimportar sin duplicar)
    if (p.events.some((e) => e.catId === c.id && Math.abs(e.start - it.start) < 0.06 && Math.abs(e.end - it.end) < 0.06)) { dupes++; continue; }
    const descIds = [];
    let dest = null;
    let source = 'xml';
    for (const l of it.labels) {
      if (l.group === SC_META) {
        const m = /^Destino\s+([\d.]+);([\d.]+)$/.exec(l.text);
        if (m) dest = { x2: Number(m[1]), y2: Number(m[2]) };
        if (/^Origen tracking$/i.test(l.text)) source = 'tracker';
        continue;
      }
      const group = (l.group || 'Etiquetas').slice(0, 40);
      const key = `${fold(group)}|${fold(l.text)}`;
      if (!descByKey.has(key) && !newDescs.has(key)) newDescs.set(key, { id: uid(), group, name: l.text.slice(0, 60), key: '' });
      const d = descByKey.get(key) || newDescs.get(key);
      if (!descIds.includes(d.id)) descIds.push(d.id);
    }
    planned.push({
      id: uid(),
      catId: c.id,
      t: it.start,
      start: it.start,
      end: it.end,
      descriptors: descIds,
      note: it.note.slice(0, 500),
      loc: it.pos ? normalizeLoc({ ...it.pos, ...(dest || {}) }) : null,
      source,
      track: null,
      ...(it.id ? { extId: it.id } : {}),
    });
  }

  const skipped = problems.noCode + problems.badTime;
  const late = hasVideo() ? planned.filter((e) => e.start > video.duration + 0.5).length : 0;
  const msg = [
    `"${file.name}": ${instances.length} instancia${instances.length === 1 ? '' : 's'} válida${instances.length === 1 ? '' : 's'}.`,
    `• ${planned.length} evento${planned.length === 1 ? '' : 's'} nuevo${planned.length === 1 ? '' : 's'}${dupes ? ` (${dupes} ya estaban y se omiten)` : ''}`,
    newCats.size ? `• ${newCats.size} evento${newCats.size === 1 ? '' : 's'} nuevo${newCats.size === 1 ? '' : 's'} en el panel: ${[...newCats.values()].slice(0, 6).map((c) => c.name).join(', ')}${newCats.size > 6 ? '…' : ''}` : '',
    newDescs.size ? `• ${newDescs.size} descriptor${newDescs.size === 1 ? '' : 'es'} nuevo${newDescs.size === 1 ? '' : 's'}` : '',
    skipped ? `• ${skipped} instancia${skipped === 1 ? '' : 's'} no válida${skipped === 1 ? '' : 's'} (${problems.noCode} sin <code>, ${problems.badTime} con tiempos no válidos)` : '',
    problems.swapped ? `• ${problems.swapped} con inicio y fin invertidos (se corrigen)` : '',
    late ? `⚠ ${late} empiezan después del final del video abierto: ¿es el video correcto?` : '',
  ].filter(Boolean).join('\n') + '\n\nSe añadirán a este partido. ¿Continuar?';
  if (!planned.length) { toast(dupes ? 'Todas las instancias del XML ya estaban en el partido' : 'El XML no tiene instancias para importar'); return; }
  if (!confirm(msg)) return;

  p.categories.push(...newCats.values());
  p.descriptors.push(...newDescs.values());
  p.events.push(...planned);
  p.events.sort((a, b) => a.start - b.start);
  commit();
  toast(`Importadas ${planned.length} instancias de Sportscode`);
}
