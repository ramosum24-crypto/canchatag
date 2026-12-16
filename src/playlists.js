'use strict';
/*
 * TROPSIQ — playlists curadas, modo presentación y exportación de video.
 *
 * No duplica el reproductor: usa la cola de clips de app.js (playClips / stepClip),
 * los Freeze Frames (startFreeze / toggleFreezeHold), el cintillo (#caption) y el
 * dibujo de trazos (paintShapes). La exportación compone en un canvas fuera de
 * pantalla el video, los dibujos (con su pausa real) y las notas, y lo graba con
 * MediaRecorder.
 */

const pls = {
  openId: null,     // playlist abierta en el detalle (null = listado)
  dragId: null,     // clip que se está arrastrando
  exporting: null,  // exportación en curso
  hudTimer: 0,
};
const plById = (id) => state.project.playlists.find((p) => p.id === id) || null;

/** Clips reproducibles de una playlist (con su nota táctica como cintillo). */
function plClips(pl) {
  return pl.items
    .map((it) => { const ev = evById(it.eventId); return ev ? clipOf(ev, { note: it.note, caption: true, itemId: it.id }) : null; })
    .filter(Boolean);
}
/** Dibujos (Freeze Frames) que caen dentro de un clip, en orden. */
const clipFreezes = (clip) => teles().filter((t) => t.t >= clip.start - 0.001 && t.t < clip.end).sort((a, b) => a.t - b.t);
/** Duración real de reproducción: clips + pausas tácticas. */
function clipsDuration(clips) {
  let d = 0;
  for (const c of clips) { d += c.end - c.start; for (const t of clipFreezes(c)) d += t.duration; }
  return d;
}

/* ============================================================
 * Pestaña Playlist: listado y detalle
 * ============================================================ */
function renderPlaylists(why) {
  const all = state.project.playlists;
  $('#plBadge').textContent = all.length ? String(all.length) : '';
  if (pls.openId && !plById(pls.openId)) pls.openId = null;
  $('#plListView').classList.toggle('hidden', !!pls.openId);
  $('#plDetailView').classList.toggle('hidden', !pls.openId);
  if (state.tab !== 'playlist') return;
  if (!pls.openId) { renderPlList(); return; }
  // Mientras se escribe una nota no se reconstruye la lista (se perdería el foco)
  if (why !== 'all' && $('#plItems').contains(document.activeElement)) { markPlaying(); return; }
  renderPlDetail();
}
onRender(renderPlaylists);

function renderPlList() {
  const all = state.project.playlists;
  $('#plCount').textContent = all.length ? `${all.length} playlist${all.length === 1 ? '' : 's'}` : '';
  const ul = $('#plList');
  if (!all.length) {
    ul.innerHTML = `<li class="empty">Aún no hay playlists.<br><small>Crea una con <b>＋ Nueva playlist</b>, o desde la <b>Lista</b>: el botón ＋▤ de cada evento,
      <b>Enviar filtrados a Playlist</b> o marcando varios eventos. También puedes enviar sugerencias del tracking.</small></li>`;
    return;
  }
  ul.innerHTML = all.map((pl) => {
    const clips = plClips(pl);
    const cats = [...new Set(clips.map((c) => evById(c.eventId)?.catId))].map(cat).filter(Boolean);
    const notes = pl.items.filter((it) => it.note).length;
    return `<li class="pl-card" data-id="${esc(pl.id)}">
      <div class="pl-card-main">
        <b>${esc(pl.name)}</b>
        <span class="muted small">${clips.length} clip${clips.length === 1 ? '' : 's'} · ${fmt(clipsDuration(clips))}${notes ? ` · ${notes} nota${notes === 1 ? '' : 's'}` : ''}</span>
        <span class="pl-cats">${cats.slice(0, 8).map((c) => `<span class="ev-dot" title="${esc(c.name)}" style="--c:${safeColor(c.color)}"></span>`).join('')}</span>
      </div>
      <div class="pl-card-actions">
        <button type="button" class="btn btn-sm" data-a="present" title="Presentar en pantalla completa"${clips.length ? '' : ' disabled'}>⛶</button>
        <button type="button" class="btn btn-sm" data-a="open">Abrir →</button>
      </div>
    </li>`;
  }).join('');
}

function renderPlDetail() {
  const pl = plById(pls.openId);
  if (!pl) return;
  if (document.activeElement !== $('#plName')) $('#plName').value = pl.name;
  const clips = plClips(pl);
  const nFrz = clips.reduce((n, c) => n + clipFreezes(c).length, 0);
  $('#plInfo').textContent = clips.length
    ? `${clips.length} clip${clips.length === 1 ? '' : 's'} · ${fmt(clipsDuration(clips))}${nFrz ? ` (con ${nFrz} pausa${nFrz === 1 ? '' : 's'} táctica${nFrz === 1 ? '' : 's'})` : ''} · arrastra ⋮⋮ para reordenar`
    : 'Playlist vacía. Añade clips desde la Lista (botón ＋▤ o Enviar filtrados a Playlist).';
  for (const id of ['plPresent', 'plPlay', 'plExport']) $(`#${id}`).disabled = !clips.length || !!(id === 'plExport' && pls.exporting);

  const ol = $('#plItems');
  ol.innerHTML = '';
  pl.items.forEach((it, i) => {
    const ev = evById(it.eventId);
    if (!ev) return;
    const c = cat(ev.catId);
    const frz = clipFreezes(clipOf(ev)).length;
    const li = el('li', 'pl-item');
    li.dataset.id = it.id;
    li.style.setProperty('--c', safeColor(c?.color));
    li.innerHTML = `
      <span class="pl-grip" title="Arrastra para reordenar" aria-hidden="true">⋮⋮</span>
      <span class="pl-n">${i + 1}</span>
      <div class="pl-body">
        <div class="pl-line"><span class="ev-name">${esc(c?.name || '(sin categoría)')}</span>
          ${ev.source === 'tracker' ? '<span class="chip ico auto" title="Detectado por el tracking">⚙</span>' : ''}
          ${frz ? `<span class="chip ico" title="Pausas tácticas con dibujo">❄ ${frz}</span>` : ''}
          <span class="ev-time">${fmt(ev.start)}–${fmt(ev.end)}</span></div>
        <input class="pl-note" type="text" maxlength="280" placeholder="Nota táctica (se ve como cintillo)…" value="${esc(it.note)}" aria-label="Nota táctica del clip ${i + 1}">
      </div>
      <div class="pl-item-actions">
        <button type="button" data-a="play" title="Reproducir desde este clip">▶</button>
        <button type="button" data-a="up" title="Subir"${i ? '' : ' disabled'}>▲</button>
        <button type="button" data-a="down" title="Bajar"${i < pl.items.length - 1 ? '' : ' disabled'}>▼</button>
        <button type="button" data-a="del" title="Quitar de la playlist">✕</button>
      </div>`;
    ol.appendChild(li);
  });
  markPlaying();
}

/** Resalta el clip que suena si se está reproduciendo esta playlist. */
function markPlaying() {
  const clip = currentClip();
  $$('#plItems .pl-item').forEach((li) => li.classList.toggle('playing', !!clip && clip.itemId === li.dataset.id));
}

function openPlaylist(id) {
  pls.openId = id;
  renderPlaylists('all');
  $('#plName').blur();
}

function movePlItem(pl, from, to) {
  if (from < 0 || to < 0 || from >= pl.items.length || to >= pl.items.length || from === to) return;
  const [it] = pl.items.splice(from, 1);
  pl.items.splice(to, 0, it);
  commit();
}

/* ---------- Eventos de la pestaña ---------- */
$('#plNew').addEventListener('click', () => {
  const name = prompt('Nombre de la playlist (ej. "Salida de balón", "Rival - Balón parado", "Individual #9"):', '');
  if (name === null) return;
  const pl = createPlaylist(name);
  commit();
  openPlaylist(pl.id);
});
$('#plList').addEventListener('click', (e) => {
  const li = e.target.closest('.pl-card');
  if (!li) return;
  const a = e.target.closest('button')?.dataset.a;
  if (a === 'present') startPresentation(li.dataset.id);
  else openPlaylist(li.dataset.id);
});
$('#plBack').addEventListener('click', () => { pls.openId = null; renderPlaylists('all'); });
$('#plName').addEventListener('input', (e) => {
  const pl = plById(pls.openId);
  if (!pl) return;
  pl.name = e.target.value.slice(0, 80);
  save();
});
$('#plName').addEventListener('change', (e) => {
  const pl = plById(pls.openId);
  if (pl && !pl.name.trim()) { pl.name = 'Playlist'; e.target.value = pl.name; save(); }
});
$('#plMore').addEventListener('click', (e) => {
  const pl = plById(pls.openId);
  if (!pl) return;
  openMenu(e.currentTarget, [
    { label: 'Duplicar playlist', onClick: () => {
      const copy = { id: uid(), name: `${pl.name} (copia)`, items: pl.items.map((it) => ({ ...it, id: uid() })) };
      state.project.playlists.push(copy);
      commit();
      openPlaylist(copy.id);
    } },
    { label: 'Exportar XML (Sportscode)', hint: 'solo estos clips', disabled: !pl.items.length,
      onClick: () => exportSportscode(pl.items.map((it) => evById(it.eventId)).filter(Boolean), pl.name) },
    { label: 'Filtrar la Lista por esta playlist', onClick: () => {
      state.filters = { mode: 'and', conds: [{ type: 'has', id: 'pl' }] };
      showTab('list');
      setListMode('events');
      refreshFiltered();
    } },
    { sep: true },
    { label: 'Borrar playlist…', onClick: () => {
      if (!confirm(`¿Borrar la playlist "${pl.name}"? Los eventos no se borran.`)) return;
      state.project.playlists = state.project.playlists.filter((p) => p.id !== pl.id);
      pls.openId = null;
      commit();
    } },
  ]);
});
$('#plPresent').addEventListener('click', () => startPresentation(pls.openId));
$('#plPlay').addEventListener('click', () => {
  const pl = plById(pls.openId);
  if (pl) playClips(plClips(pl), { name: pl.name });
});
$('#plExport').addEventListener('click', () => exportPlaylistVideo(pls.openId));

const plItems = $('#plItems');
plItems.addEventListener('click', (e) => {
  const li = e.target.closest('.pl-item');
  const pl = plById(pls.openId);
  if (!li || !pl) return;
  const i = pl.items.findIndex((it) => it.id === li.dataset.id);
  const it = pl.items[i];
  const a = e.target.closest('button')?.dataset.a;
  if (a === 'play') { playClips(plClips(pl), { name: pl.name, startIdx: plClips(pl).findIndex((c) => c.itemId === it.id) }); return; }
  if (a === 'up') { movePlItem(pl, i, i - 1); return; }
  if (a === 'down') { movePlItem(pl, i, i + 1); return; }
  if (a === 'del') { pl.items.splice(i, 1); commit(); return; }
  if (e.target.closest('input')) return;
  selectEvent(it.eventId, true);
});
plItems.addEventListener('input', (e) => {
  if (!e.target.classList.contains('pl-note')) return;
  const pl = plById(pls.openId);
  const it = pl?.items.find((x) => x.id === e.target.closest('.pl-item').dataset.id);
  if (!it) return;
  it.note = e.target.value.slice(0, 280);
  save();
  // si ese clip está sonando, el cintillo se actualiza al momento
  const clip = currentClip();
  if (clip && clip.itemId === it.id) { clip.note = it.note; showCaption(clip, evById(clip.eventId)); }
});
plItems.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.classList.contains('pl-note')) e.target.blur();
});

// Reordenar con arrastrar y soltar (solo desde el asa ⋮⋮, para no interferir con la nota)
plItems.addEventListener('pointerdown', (e) => {
  const grip = e.target.closest('.pl-grip');
  if (grip) grip.closest('.pl-item').draggable = true;
});
// un clic en el asa sin arrastrar no debe dejar la fila arrastrable (molestaría al seleccionar la nota)
plItems.addEventListener('pointerup', () => {
  if (!pls.dragId) $$('#plItems .pl-item[draggable="true"]').forEach((x) => { x.draggable = false; });
});
plItems.addEventListener('dragstart', (e) => {
  const li = e.target.closest('.pl-item');
  if (!li || !li.draggable) { e.preventDefault(); return; }
  pls.dragId = li.dataset.id;
  li.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', li.dataset.id);
});
const clearDropMarks = () => $$('#plItems .drop-before, #plItems .drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
plItems.addEventListener('dragover', (e) => {
  if (!pls.dragId) return;
  e.preventDefault();
  e.stopPropagation(); // que no se active el aviso de "soltar archivo" de la ventana
  e.dataTransfer.dropEffect = 'move';
  const li = e.target.closest('.pl-item');
  clearDropMarks();
  if (!li || li.dataset.id === pls.dragId) return;
  const r = li.getBoundingClientRect();
  li.classList.add(e.clientY < r.top + r.height / 2 ? 'drop-before' : 'drop-after');
});
plItems.addEventListener('drop', (e) => {
  if (!pls.dragId) return;
  e.preventDefault();
  e.stopPropagation();
  const pl = plById(pls.openId);
  const li = e.target.closest('.pl-item');
  if (pl && li && li.dataset.id !== pls.dragId) {
    const from = pl.items.findIndex((it) => it.id === pls.dragId);
    const r = li.getBoundingClientRect();
    let to = pl.items.findIndex((it) => it.id === li.dataset.id) + (e.clientY >= r.top + r.height / 2 ? 1 : 0);
    if (from < to) to--;
    if (from >= 0 && to !== from) {
      const [it] = pl.items.splice(from, 1);
      pl.items.splice(to, 0, it);
      commit();
    }
  }
  clearDropMarks();
});
plItems.addEventListener('dragend', () => {
  pls.dragId = null;
  clearDropMarks();
  $$('#plItems .pl-item').forEach((x) => { x.draggable = false; x.classList.remove('dragging'); });
});

/* ============================================================
 * Modo presentación (Fullscreen API)
 * ============================================================ */
const wrapEl = $('#videoWrap');

function startPresentation(plId, startIdx = 0) {
  const pl = plById(plId);
  if (!pl) return;
  if (!hasVideo()) { toast('Primero abre el video del partido'); return; }
  const clips = plClips(pl);
  if (!clips.length) { toast('La playlist no tiene clips'); return; }
  closeMenu();
  setTool('none');
  state.present = { playlistId: pl.id, ended: false };
  wrapEl.classList.add('presenting');
  // requestFullscreen debe llamarse dentro del clic; si falla, se usa toda la ventana
  const req = wrapEl.requestFullscreen ? wrapEl.requestFullscreen({ navigationUI: 'hide' }) : Promise.reject(new Error('sin Fullscreen API'));
  // algunos WebView dejan la promesa sin resolver: tras un momento se usa también toda la ventana
  const fallback = () => { if (state.present && !document.fullscreenElement) wrapEl.classList.add('pseudo-fs'); };
  req.catch(fallback);
  clearTimeout(pls.fsTimer);
  pls.fsTimer = setTimeout(fallback, 1200);
  $('#presHud').classList.remove('hidden');
  $('#presEnd').classList.add('hidden');
  playClips(clips, { name: pl.name, startIdx });
  pokeHud();
}

function exitPresentation() {
  if (!state.present) return;
  state.present = null;
  endFreeze(false);
  stopQueue();
  clearTimeout(pls.hudTimer);
  clearTimeout(pls.fsTimer);
  wrapEl.classList.remove('presenting', 'pseudo-fs', 'idle');
  $('#presHud').classList.add('hidden');
  $('#presEnd').classList.add('hidden');
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  // de vuelta al listado de playlists
  pls.openId = null;
  showTab('playlist');
  renderPlaylists('all');
}

/** Llamado por stepClip al pasar del último clip. */
function presentationEnd() {
  const pr = state.present;
  if (!pr) return;
  pr.ended = true;
  video.pause();
  state.clipEnd = null;
  hideCaption();
  const pl = plById(pr.playlistId);
  $('#presEndInfo').textContent = pl ? `${pl.name} · ${state.queue.length} clip${state.queue.length === 1 ? '' : 's'}` : '';
  $('#presEnd').classList.remove('hidden');
  wrapEl.classList.remove('idle');
  updatePresHud();
}

function presStep(d) {
  const pr = state.present;
  if (!pr) return;
  if (pr.ended) {
    if (d < 0) { pr.ended = false; $('#presEnd').classList.add('hidden'); state.queueIdx = state.queue.length - 1; startClip(); }
    return;
  }
  stepClip(d);
}

function presGo(i) {
  const pr = state.present;
  if (!pr) return;
  pr.ended = false;
  $('#presEnd').classList.add('hidden');
  state.queueIdx = clamp(i, 0, state.queue.length - 1);
  startClip();
}

/** Espacio: pausa/reanuda el video o, durante un Freeze Frame, su cuenta atrás. */
function presTogglePause() {
  const pr = state.present;
  if (!pr || pr.ended) return;
  if (!toggleFreezeHold()) {
    if (video.paused) video.play(); else video.pause();
  }
  updatePresHud();
}

function presentationKey(e) {
  if (e.key === ' ' || e.key === 'Spacebar') {
    e.preventDefault();
    if (document.activeElement instanceof HTMLButtonElement) document.activeElement.blur();
    presTogglePause();
  } else if (e.key === 'ArrowRight') { e.preventDefault(); presStep(1); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); presStep(-1); }
  else if (e.key === 'Escape') { e.preventDefault(); exitPresentation(); }
  else if (e.key === 'Home') { e.preventDefault(); presGo(0); }
  pokeHud();
}

function updatePresHud() {
  const pr = state.present;
  if (!pr) return;
  const pl = plById(pr.playlistId);
  const n = state.queue.length;
  const i = state.queueIdx;
  const clip = currentClip();
  const ev = clip && evById(clip.eventId);
  const c = ev && cat(ev.catId);
  $('#presTitle').textContent = `${pl?.name || ''}${c ? ` · ${c.name}` : ''}`;
  $('#presCount').textContent = n ? `${Math.min(i + 1, n)} / ${n}` : '';
  const dots = $('#presDots');
  if (dots.childElementCount !== n) {
    dots.innerHTML = Array.from({ length: n }, (_, k) => `<button type="button" data-i="${k}" title="Clip ${k + 1}"></button>`).join('');
  }
  [...dots.children].forEach((b, k) => { b.classList.toggle('on', k === i); b.classList.toggle('done', k < i || pr.ended); });
  const held = state.freeze ? state.freeze.heldAt != null : video.paused;
  $('#presPlay').textContent = held || pr.ended ? '▶' : '❚❚';
}

function pokeHud() {
  if (!state.present) return;
  wrapEl.classList.remove('idle');
  clearTimeout(pls.hudTimer);
  pls.hudTimer = setTimeout(() => {
    if (state.present && !state.present.ended && !video.paused) wrapEl.classList.add('idle');
  }, 2500);
}

onRender((why) => { if (why === 'clip' && state.present) updatePresHud(); });
video.addEventListener('play', () => { if (state.present) { updatePresHud(); pokeHud(); } });
video.addEventListener('pause', () => { if (state.present) { updatePresHud(); wrapEl.classList.remove('idle'); } });
wrapEl.addEventListener('pointermove', pokeHud);
$('#presPrev').addEventListener('click', () => presStep(-1));
$('#presNext').addEventListener('click', () => presStep(1));
$('#presPlay').addEventListener('click', presTogglePause);
$('#presExit').addEventListener('click', exitPresentation);
$('#presBack').addEventListener('click', exitPresentation);
$('#presRestart').addEventListener('click', () => presGo(0));
$('#presDots').addEventListener('click', (e) => { const b = e.target.closest('button[data-i]'); if (b) presGo(Number(b.dataset.i)); });
document.addEventListener('fullscreenchange', () => {
  // Esc del navegador (o F11) sale de la pantalla completa: termina la presentación
  if (document.fullscreenElement) { wrapEl.classList.remove('pseudo-fs'); return; } // llegó tarde: manda la real
  if (state.present && !wrapEl.classList.contains('pseudo-fs')) exitPresentation();
});

/* ============================================================
 * Exportación de video ("clips quemados")
 * ============================================================ */
/*
 * Formatos en orden de preferencia. Que isTypeSupported diga que sí no basta:
 * el formato final se lee de recorder.mimeType / blob.type, y la extensión sale de ahí.
 */
const REC_TYPES_AV = [
  'video/mp4;codecs=avc1.640028,mp4a.40.2',
  'video/mp4;codecs=avc1.4D401F,mp4a.40.2',
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
];
const REC_TYPES_V = [
  'video/mp4;codecs=avc1.640028',
  'video/mp4;codecs=avc1.42E01E',
  'video/mp4',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
];

function pickRecorderType(withAudio) {
  for (const t of withAudio ? REC_TYPES_AV : REC_TYPES_V) if (MediaRecorder.isTypeSupported(t)) return t;
  return '';
}

/** Describe un tipo MIME real: { ext, label } (nunca llama MP4 a un WebM). */
function describeMime(mime) {
  const m = String(mime || '').toLowerCase();
  const ext = m.startsWith('video/mp4') ? 'mp4' : m.startsWith('video/webm') ? 'webm' : m.startsWith('video/x-matroska') ? 'mkv' : '';
  const codec = /avc1|h264/.test(m) ? 'H.264' : /vp09|vp9/.test(m) ? 'VP9' : /vp8/.test(m) ? 'VP8' : /av01|av1/.test(m) ? 'AV1' : '';
  return { ext, label: `${ext ? ext.toUpperCase() : 'Video'}${codec ? ` (${codec})` : ''}` };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function seekVideo(v, t) {
  return new Promise((resolve) => {
    let timer = 0;
    const done = () => { clearTimeout(timer); v.removeEventListener('seeked', done); resolve(); };
    v.addEventListener('seeked', done);
    timer = setTimeout(done, 4000); // archivos con pocos fotogramas clave: no colgarse
    v.currentTime = t;
  });
}

function waitEvent(target, name, ms = 15000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { target.removeEventListener(name, ok); reject(new Error(`tiempo agotado esperando ${name}`)); }, ms);
    const ok = () => { clearTimeout(timer); resolve(); };
    target.addEventListener(name, ok, { once: true });
  });
}

/** Ajusta un texto a un ancho máximo, en como mucho maxLines líneas. */
function wrapLines(ctx, text, maxW, maxLines) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width <= maxW || !line) line = test;
    else { lines.push(line); line = w; }
    if (lines.length === maxLines) break;
  }
  if (lines.length < maxLines && line) lines.push(line);
  if (lines.length === maxLines && words.join(' ').length > lines.join(' ').length) {
    let last = lines[maxLines - 1];
    while (last.length > 1 && ctx.measureText(`${last}…`).width > maxW) last = last.slice(0, -1);
    lines[maxLines - 1] = `${last}…`;
  }
  return lines;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Cintillo quemado: tipo de evento, minuto y nota táctica, más el contador de clips. */
function paintCaption(ctx, W, H, clip, ev, i, n) {
  const c = cat(ev.catId);
  const u = H / 720; // unidad relativa a 720p
  const font = '"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif';
  const pad = 14 * u;
  const x0 = 28 * u;
  const maxW = Math.min(W * 0.62, 760 * u);
  ctx.save();
  ctx.font = `600 ${17 * u}px ${font}`;
  const tag = `${c?.name || ''}   ${fmt(clip.start)}`;
  let noteLines = [];
  if (clip.note) {
    ctx.font = `600 ${25 * u}px ${font}`;
    noteLines = wrapLines(ctx, clip.note, maxW - 2 * pad, 3);
  }
  ctx.font = `600 ${17 * u}px ${font}`;
  const tagW = ctx.measureText(tag).width + 22 * u;
  ctx.font = `600 ${25 * u}px ${font}`;
  const noteW = noteLines.reduce((m, l) => Math.max(m, ctx.measureText(l).width), 0);
  const boxW = Math.min(maxW, Math.max(tagW, noteW) + 2 * pad + 6 * u);
  const boxH = pad * 2 + 22 * u + (noteLines.length ? noteLines.length * 32 * u + 6 * u : 0);
  const y0 = H - boxH - 34 * u;

  ctx.fillStyle = 'rgba(12,20,36,.84)';
  roundRect(ctx, x0, y0, boxW, boxH, 8 * u);
  ctx.fill();
  ctx.fillStyle = '#36C5E8'; // Electric Cyan: acento de marca
  ctx.fillRect(x0, y0 + 8 * u, 4 * u, boxH - 16 * u);

  let y = y0 + pad + 11 * u;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = safeColor(c?.color);
  ctx.fillRect(x0 + pad + 6 * u, y - 6 * u, 12 * u, 12 * u);
  ctx.font = `600 ${17 * u}px ${font}`;
  ctx.fillStyle = '#F2F5F7';
  ctx.fillText(tag, x0 + pad + 26 * u, y);
  ctx.font = `600 ${25 * u}px ${font}`;
  y += 22 * u + 8 * u;
  for (const l of noteLines) { ctx.fillText(l, x0 + pad + 6 * u, y + 10 * u); y += 32 * u; }

  // contador discreto arriba a la derecha
  const cnt = `${i + 1} / ${n}`;
  ctx.font = `700 ${15 * u}px ${font}`;
  const cw = ctx.measureText(cnt).width + 20 * u;
  ctx.fillStyle = 'rgba(12,20,36,.7)';
  roundRect(ctx, W - cw - 22 * u, 20 * u, cw, 28 * u, 14 * u);
  ctx.fill();
  ctx.fillStyle = '#F2F5F7';
  ctx.fillText(cnt, W - cw - 12 * u, 34 * u);
  ctx.restore();
}

function setExportUI(title, k, status) {
  $('#exportCard').classList.remove('hidden');
  if (title != null) $('#exportTitle').textContent = title;
  $('#exportFill').style.width = `${clamp(k * 100, 0, 100)}%`;
  if (status != null) $('#exportStatus').textContent = status;
}

async function exportPlaylistVideo(plId) {
  const pl = plById(plId);
  if (!pl) return;
  if (pls.exporting) { toast('Ya hay una exportación en curso'); return; }
  if (!hasVideo()) { toast('Primero abre el video del partido'); return; }
  const clips = plClips(pl);
  if (!clips.length) { toast('La playlist no tiene clips'); return; }
  if (typeof MediaRecorder === 'undefined' || !HTMLCanvasElement.prototype.captureStream) {
    toast('Este navegador no puede grabar video (MediaRecorder). Usa Chrome, Edge o el programa de escritorio.');
    return;
  }

  const job = { cancelled: false, raf: 0 };
  pls.exporting = job;
  renderPlaylists('all');
  // El contexto de audio se crea dentro del clic (política de reproducción automática)
  let ac = null;
  try { ac = new AudioContext(); } catch { ac = null; }
  const v = document.createElement('video');
  v.className = 'export-src';
  v.preload = 'auto';
  v.playsInline = true;
  let stream = null;
  let rec = null;
  const chunks = [];
  const onVis = () => {
    // Con la ventana oculta el navegador deja de pintar: se pausa la grabación para no perder cuadros
    job.hidden = document.hidden;
    if (document.hidden) setExportUI(null, job.k || 0, 'En pausa: vuelve a mostrar TROPSIQ para seguir exportando.');
  };
  document.addEventListener('visibilitychange', onVis);

  const total = clipsDuration(clips);
  let done = 0;
  const progress = (extra, i) => {
    job.k = (done + extra) / total;
    setExportUI(null, job.k, `Clip ${i + 1} de ${clips.length} · ${fmt(done + extra)} / ${fmt(total)}${job.fmt ? ` · ${job.fmt}` : ''}`);
  };

  try {
    setExportUI(`Exportando "${pl.name}"`, 0, 'Preparando…');
    document.body.appendChild(v); // en el DOM (oculto) para que el navegador decodifique los cuadros
    v.src = video.currentSrc;
    await waitEvent(v, 'loadedmetadata');
    const sc = Math.min(1, 1920 / v.videoWidth, 1080 / v.videoHeight);
    const W = Math.max(2, Math.round((v.videoWidth * sc) / 2) * 2);
    const H = Math.max(2, Math.round((v.videoHeight * sc) / 2) * 2);
    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext('2d', { alpha: false });
    stream = cv.captureStream(30);

    // Audio del partido sin que suene en los altavoces: elemento -> grafo -> pista grabada
    if (ac) {
      try {
        const srcNode = ac.createMediaElementSource(v);
        const dest = ac.createMediaStreamDestination();
        srcNode.connect(dest);
        for (const tr of dest.stream.getAudioTracks()) stream.addTrack(tr);
        await ac.resume().catch(() => {});
      } catch (err) { console.warn('Exportación sin audio', err); }
    }
    const withAudio = stream.getAudioTracks().length > 0;
    const mime = pickRecorderType(withAudio);
    rec = new MediaRecorder(stream, {
      ...(mime ? { mimeType: mime } : {}),
      videoBitsPerSecond: H >= 1000 ? 8_000_000 : H >= 700 ? 5_000_000 : 2_500_000,
      ...(withAudio ? { audioBitsPerSecond: 128_000 } : {}),
    });
    job.fmt = describeMime(rec.mimeType || mime).label;
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    const stopped = new Promise((r) => { rec.onstop = r; });
    job.rec = rec;
    const lineScale = W / 1000;

    const drawFrame = (shapes, clip, ev, i) => {
      ctx.drawImage(v, 0, 0, W, H);
      if (shapes) paintShapes(ctx, shapes, W, H, lineScale);
      paintCaption(ctx, W, H, clip, ev, i, clips.length);
    };
    const waitVisible = async () => { while (job.hidden && !job.cancelled) await sleep(200); };
    const recPause = () => { if (rec.state === 'recording') rec.pause(); };
    const recGo = () => { if (rec.state === 'inactive') rec.start(1000); else if (rec.state === 'paused') rec.resume(); };
    const playSrc = async () => {
      try { await v.play(); } catch { v.muted = true; await v.play(); }
    };

    for (let i = 0; i < clips.length && !job.cancelled; i++) {
      const clip = clips[i];
      const ev = evById(clip.eventId);
      const frz = clipFreezes(clip);
      let fi = 0;
      let extra = 0; // pausas tácticas ya grabadas en este clip
      recPause();
      await seekVideo(v, clip.start);
      drawFrame(null, clip, ev, i);
      await waitVisible();
      recGo();
      await playSrc();

      await new Promise((resolve) => {
        const step = async () => {
         try {
          if (job.cancelled) { resolve(); return; }
          if (job.hidden) {
            v.pause(); recPause();
            await waitVisible();
            if (job.cancelled) { resolve(); return; }
            recGo(); await playSrc();
          }
          const t = v.currentTime;
          // Freeze Frame: se congela exactamente en su instante y dura su tiempo real
          if (fi < frz.length && t >= frz[fi].t - 1 / 60) {
            const tele = frz[fi++];
            v.pause();
            recPause();
            await seekVideo(v, tele.t);
            drawFrame(tele.shapes, clip, ev, i);
            recGo();
            let t0 = performance.now();
            const ms = tele.duration * 1000;
            while (!job.cancelled) {
              const elapsed = performance.now() - t0;
              if (elapsed >= ms) break;
              if (job.hidden) {
                // el tiempo con la ventana oculta no cuenta: la pausa táctica dura lo mismo en el video
                const h0 = performance.now();
                recPause();
                await waitVisible();
                recGo();
                t0 += performance.now() - h0;
                continue;
              }
              drawFrame(tele.shapes, clip, ev, i);
              progress(clamp(tele.t - clip.start, 0, Infinity) + extra + elapsed / 1000, i);
              await sleep(1000 / 30);
            }
            extra += tele.duration;
            drawFrame(null, clip, ev, i);
            if (!job.cancelled) await playSrc();
          }
          if (v.currentTime >= clip.end || v.ended) {
            v.pause();
            recPause();
            resolve();
            return;
          }
          drawFrame(null, clip, ev, i);
          progress(clamp(v.currentTime - clip.start, 0, clip.end - clip.start) + extra, i);
          job.raf = requestAnimationFrame(step);
         } catch (err) {
          job.error = err;
          job.cancelled = true;
          resolve();
         }
        };
        job.raf = requestAnimationFrame(step);
      });
      done += clip.end - clip.start + frz.reduce((s, t) => s + t.duration, 0);
    }

    if (job.cancelled) {
      if (rec.state !== 'inactive') { rec.stop(); await stopped; }
      if (job.error) throw job.error;
      toast('Exportación cancelada');
      return;
    }
    setExportUI(null, 1, 'Cerrando el archivo…');
    if (rec.state !== 'inactive') { rec.stop(); await stopped; }
    const type = rec.mimeType || mime || chunks[0]?.type || 'video/webm';
    const blob = new Blob(chunks, { type });
    chunks.length = 0;
    const info = describeMime(blob.type);
    if (!info.ext) throw new Error(`el navegador generó un formato desconocido (${blob.type || 'sin tipo'})`);
    const name = `${slug(state.project.name)}_${slug(pl.name)}.${info.ext}`;
    setExportUI(null, 1, `Listo: ${info.label}, ${(blob.size / 1048576).toFixed(1)} MB`);
    const saved = await downloadBlob(name, blob);
    if (saved) toast(info.ext === 'mp4' ? `Video guardado: ${name}` : `Video guardado como ${info.label}: este navegador no graba MP4`);
  } catch (err) {
    console.error(err);
    toast(`No se pudo exportar el video: ${err.message || err}`);
  } finally {
    // Liberar todo: bucle, fuente, pistas, audio y memoria de los fragmentos
    cancelAnimationFrame(job.raf);
    document.removeEventListener('visibilitychange', onVis);
    try { if (rec && rec.state !== 'inactive') rec.stop(); } catch { /* ya parado */ }
    if (stream) for (const tr of stream.getTracks()) tr.stop();
    v.pause();
    v.removeAttribute('src');
    v.load();
    v.remove();
    if (ac) ac.close().catch(() => {});
    chunks.length = 0;
    pls.exporting = null;
    setTimeout(() => { if (!pls.exporting) $('#exportCard').classList.add('hidden'); }, 2500);
    renderPlaylists('all');
  }
}

$('#exportCancel').addEventListener('click', () => {
  if (pls.exporting) pls.exporting.cancelled = true;
  else $('#exportCard').classList.add('hidden');
});

renderPlaylists('all');
