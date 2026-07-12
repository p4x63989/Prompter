/* ============================================================================
   Cue · teleprompter
   Single JS module, organized in sections:
     1. Helpers, storage
     2. Settings (persisted)
     3. Script library (persisted)
     4. Views and sheets
     5. Library rendering
     6. Editor
     7. Multi-script .txt import
     8. Prompter engine (WPM scroll, focus band, mirror, countdown)
     9. Voice-aware auto-scroll (pace/pause detection, NOT speech-to-text)
    10. Keyboard and tap zones
    11. Phone remote (MQTT over WebSocket, pairing code + QR)
    12. Init + service worker
   Target platform: iPadOS Safari, installed as a PWA.
   ========================================================================= */

'use strict';

/* ------------------------------------------------------------------ 1. Helpers */

const $  = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const LS_SCRIPTS  = 'cue.scripts.v1';
const LS_SETTINGS = 'cue.settings.v1';

function loadJSON(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key)); return v ?? fallback; }
  catch { return fallback; }
}
function saveJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); }
  catch (e) { toast('Could not save. Storage may be full.'); }
}
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

function wordCount(text) {
  const t = (text || '').trim();
  return t ? t.split(/\s+/).length : 0;
}
function fmtDuration(words, wpm) {
  const secs = Math.round((words / Math.max(wpm, 1)) * 60);
  const m = Math.floor(secs / 60), s = secs % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

let toastTimer = null;
function toast(msg, ms = 2600) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
}

/* ------------------------------------------------------------------ 2. Settings */

const DEFAULTS = {
  wpm: 140,
  fontSize: 64,        // px
  lineHeight: 150,     // percent
  textColor: '#f2efe6',
  bgColor: '#000000',
  focusPct: 38,        // vertical position of the focus band, % from top
  fadeOutside: true,
  mirror: false,
  voiceSensitivity: 55, // 1..100, higher pauses on softer voices
  lastScriptId: null,
};
const settings = Object.assign({}, DEFAULTS, loadJSON(LS_SETTINGS, {}));

function persistSettings() { saveJSON(LS_SETTINGS, settings); }

function applyVisualSettings() {
  const r = document.documentElement.style;
  r.setProperty('--p-size', settings.fontSize + 'px');
  r.setProperty('--p-line', settings.lineHeight / 100);
  r.setProperty('--p-ink', settings.textColor);
  r.setProperty('--p-bg', settings.bgColor);
  r.setProperty('--focus-y', settings.focusPct + '%');
  $('#stage').classList.toggle('fading', settings.fadeOutside);
  // labels in the settings sheet
  $('#lbl-fontsize').textContent   = settings.fontSize + ' px';
  $('#lbl-lineheight').textContent = (settings.lineHeight / 100).toFixed(2) + '×';
  $('#lbl-focus').textContent      = settings.focusPct + '%';
  $('#lbl-sens').textContent       = settings.voiceSensitivity;
  $('#wpm-readout').textContent    = (typeof prompter !== 'undefined' ? prompter.wpm : settings.wpm) + ' wpm';
  $('#btn-mirror').classList.toggle('primary', settings.mirror);
  prompter.relayout();
}

const PRESETS = {
  black:    { bgColor: '#000000', textColor: '#f2efe6' }, // true black, for OLED rooms
  charcoal: { bgColor: '#121417', textColor: '#e8e6e1' },
  light:    { bgColor: '#f5f2ea', textColor: '#17181a' },
};

/* ------------------------------------------------------------------ 3. Library */

let scripts = loadJSON(LS_SCRIPTS, []);
function persistScripts() {
  saveJSON(LS_SCRIPTS, scripts);
  if (typeof remoteHost !== 'undefined') remoteHost.publishLibrary(); // live sync to a paired computer
}
function scriptById(id) { return scripts.find(s => s.id === id); }
function scriptIndex(id) { return scripts.findIndex(s => s.id === id); }

/* ------------------------------------------------------------------ 4. Views */

const VIEWS = ['library', 'editor', 'prompter', 'remote', 'reader'];
function showView(name) {
  VIEWS.forEach(v => $('#view-' + v).classList.toggle('hidden', v !== name));
  if (name !== 'prompter') prompter.stop();
  if (name !== 'reader' && typeof reader !== 'undefined') reader.stop();
}
function openSheet(id)  { $(id).classList.remove('hidden'); }
function closeSheet(id) { $(id).classList.add('hidden'); }
$$('.sheet [data-close]').forEach(b =>
  b.addEventListener('click', () => b.closest('.sheet').classList.add('hidden')));

/* ------------------------------------------------------------------ 5. Library rendering */

let selectMode = false;
const selected = new Set();

function scriptWpm(s) { return s.wpm || settings.wpm; }

function renderLibrary() {
  const list = $('#library-list');
  list.innerHTML = '';
  $('#library-empty').classList.toggle('hidden', scripts.length > 0);
  $('#bulkbar').classList.toggle('hidden', !selectMode);
  $('#btn-select').classList.toggle('primary', selectMode);
  $('#bulk-count').textContent = `${selected.size} selected`;
  $('#bulk-all').textContent = selected.size === scripts.length && scripts.length ? 'Select none' : 'Select all';

  scripts.forEach((s, i) => {
    const li = document.createElement('li');
    const isSel = selected.has(s.id);
    li.className = 'script-card'
      + (s.id === settings.lastScriptId ? ' playing' : '')
      + (isSel ? ' selected' : '');

    const words = wordCount(s.body);
    const wpm = scriptWpm(s);
    li.innerHTML = `
      ${selectMode ? `<input type="checkbox" class="script-check" ${isSel ? 'checked' : ''}>` : '<span class="script-cue"></span>'}
      <div class="script-main">
        <div class="script-title"></div>
        <div class="script-meta">${words} words · ~${fmtDuration(words, wpm)} at ${wpm} wpm</div>
      </div>
      <div class="script-actions" ${selectMode ? 'style="display:none"' : ''}>
        <button class="icon-btn" data-act="rename" title="Rename">Aa</button>
        <button class="icon-btn" data-act="edit"   title="Edit text">✎</button>
        <button class="icon-btn" data-act="up"     title="Move up" ${i === 0 ? 'disabled' : ''}>↑</button>
        <button class="icon-btn" data-act="down"   title="Move down" ${i === scripts.length - 1 ? 'disabled' : ''}>↓</button>
        <button class="icon-btn" data-act="delete" title="Delete">✕</button>
      </div>`;
    li.querySelector('.script-title').textContent = s.title || 'Untitled';

    const toggleSel = () => {
      if (selected.has(s.id)) selected.delete(s.id); else selected.add(s.id);
      renderLibrary();
    };
    li.querySelector('.script-main').addEventListener('click', () => {
      if (selectMode) toggleSel(); else openPrompter(s.id);
    });
    if (selectMode) li.querySelector('.script-check').addEventListener('change', toggleSel);

    const actions = li.querySelector('.script-actions');
    if (actions) actions.addEventListener('click', (e) => {
      const act = e.target.dataset.act;
      if (!act) return;
      e.stopPropagation();
      if (act === 'edit')   openEditor(s.id);
      if (act === 'delete') { if (confirm(`Delete "${s.title}"?`)) { scripts.splice(i, 1); persistScripts(); renderLibrary(); } }
      if (act === 'up'   && i > 0)                  { [scripts[i-1], scripts[i]] = [scripts[i], scripts[i-1]]; persistScripts(); renderLibrary(); }
      if (act === 'down' && i < scripts.length - 1) { [scripts[i+1], scripts[i]] = [scripts[i], scripts[i+1]]; persistScripts(); renderLibrary(); }
      if (act === 'rename') startInlineRename(li, s);
    });
    list.appendChild(li);
  });
}

/* bulk selection actions */
$('#btn-select').addEventListener('click', () => {
  selectMode = !selectMode;
  selected.clear();
  renderLibrary();
});
$('#bulk-cancel').addEventListener('click', () => { selectMode = false; selected.clear(); renderLibrary(); });
$('#bulk-all').addEventListener('click', () => {
  if (selected.size === scripts.length) selected.clear();
  else scripts.forEach(s => selected.add(s.id));
  renderLibrary();
});
$('#bulk-delete').addEventListener('click', () => {
  if (!selected.size) { toast('Nothing selected.'); return; }
  const all = selected.size === scripts.length;
  const msg = all
    ? `Delete ALL ${scripts.length} scripts? This cannot be undone.`
    : `Delete ${selected.size} script${selected.size > 1 ? 's' : ''}? This cannot be undone.`;
  if (!confirm(msg)) return;
  scripts = scripts.filter(s => !selected.has(s.id));
  selected.clear();
  persistScripts();
  renderLibrary();
  toast('Deleted');
});
$('#bulk-speed').addEventListener('click', () => {
  if (!selected.size) { toast('Nothing selected.'); return; }
  const raw = prompt(`Reading speed (wpm) for ${selected.size} script${selected.size > 1 ? 's' : ''}:`, settings.wpm);
  if (raw === null) return;
  const v = Math.min(400, Math.max(40, parseInt(raw, 10) || 0));
  if (!v) { toast('Enter a number between 40 and 400.'); return; }
  scripts.forEach(s => { if (selected.has(s.id)) s.wpm = v; });
  persistScripts();
  renderLibrary();
  toast(`Speed set to ${v} wpm`);
});

function startInlineRename(li, script) {
  const titleEl = li.querySelector('.script-title');
  const input = document.createElement('input');
  input.className = 'rename-input';
  input.value = script.title;
  titleEl.replaceWith(input);
  input.focus(); input.select();
  const commit = () => {
    script.title = input.value.trim() || 'Untitled';
    persistScripts(); renderLibrary();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') input.blur();
    if (e.key === 'Escape') { input.value = script.title; input.blur(); }
  });
  input.addEventListener('blur', commit);
}

/* ------------------------------------------------------------------ 6. Editor */

let editingId = null;

function openEditor(id = null) {
  editingId = id;
  const s = id ? scriptById(id) : null;
  $('#editor-title').value = s ? s.title : '';
  $('#editor-body').value  = s ? s.body  : '';
  updateEditorCount();
  showView('editor');
}
function updateEditorCount() {
  const w = wordCount($('#editor-body').value);
  $('#editor-count').textContent = `${w} words · ~${fmtDuration(w, settings.wpm)}`;
}
$('#editor-body').addEventListener('input', updateEditorCount);
$('#editor-back').addEventListener('click', () => { showView('library'); renderLibrary(); });
$('#editor-save').addEventListener('click', () => {
  const title = $('#editor-title').value.trim() || 'Untitled';
  const body  = $('#editor-body').value;
  if (!body.trim()) { toast('The script is empty.'); return; }
  if (editingId) {
    const s = scriptById(editingId);
    s.title = title; s.body = body;
  } else {
    scripts.unshift({ id: uid(), title, body, created: Date.now() });
  }
  persistScripts();
  showView('library');
  renderLibrary();
  toast('Saved');
});

/* ------------------------------------------------------------------ 7. Import */

/*
 * Multi-script .txt convention (documented in the import sheet):
 *   A)  A line starting with "### " begins a new script; the rest of that
 *       line is its title.
 *   B)  Otherwise, a line containing only dashes ("---") splits scripts,
 *       and the first non-empty line of each chunk becomes its title.
 *   C)  No delimiters at all: the whole file is one script, titled after
 *       the file name.
 */
function parseMultiScriptTxt(text, filename) {
  text = text.replace(/\r\n?/g, '\n');
  const out = [];

  if (/^###\s+/m.test(text)) {
    const parts = text.split(/^###\s+/m);
    for (const part of parts) {
      if (!part.trim()) continue;
      const nl = part.indexOf('\n');
      const title = (nl === -1 ? part : part.slice(0, nl)).trim() || 'Untitled';
      const body  = (nl === -1 ? '' : part.slice(nl + 1)).trim();
      if (body) out.push({ title, body });
    }
  } else if (/^\s*-{3,}\s*$/m.test(text)) {
    const parts = text.split(/^\s*-{3,}\s*$/m);
    for (const part of parts) {
      const lines = part.split('\n');
      let title = '';
      let i = 0;
      while (i < lines.length && !lines[i].trim()) i++;
      if (i < lines.length) { title = lines[i].trim(); i++; }
      const body = lines.slice(i).join('\n').trim();
      if (title && !body) out.push({ title: title.slice(0, 60), body: title });
      else if (body)      out.push({ title: title || 'Untitled', body });
    }
  } else if (text.trim()) {
    out.push({ title: filename.replace(/\.txt$/i, ''), body: text.trim() });
  }
  return out;
}

$('#btn-import').addEventListener('click', () => {
  $('#import-wpm').value = settings.wpm;
  openSheet('#sheet-import');
});
$('#import-choose').addEventListener('click', () => $('#file-input').click());
$('#file-input').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const text = await file.text();
  const found = parseMultiScriptTxt(text, file.name);
  const importWpm = Math.min(400, Math.max(40, parseInt($('#import-wpm').value, 10) || settings.wpm));
  closeSheet('#sheet-import');
  e.target.value = '';
  if (!found.length) { toast('No scripts found in that file.'); return; }
  for (const f of found) scripts.push({ id: uid(), title: f.title, body: f.body, wpm: importWpm, created: Date.now() });
  persistScripts();
  renderLibrary();
  toast(`Imported ${found.length} script${found.length > 1 ? 's' : ''} at ${importWpm} wpm`);
});

/* ------------------------------------------------------------------ 8. Prompter engine */

const prompter = (() => {
  const stage    = $('#stage');
  const scroller = $('#scroller');

  let currentId  = null;
  let y          = 0;      // scroll offset in px
  let maxY       = 0;
  let pxPerWord  = 0;
  let playing    = false;  // user intent (play button)
  let playFactor = 0;      // eased 0..1, voice pause modulates this
  let rafId      = null;
  let lastT      = 0;
  let hudTimer   = null;
  let activeEl   = null;

  // Re-render a script that was edited remotely while loaded, keeping position.
  function refreshIfLoaded(id) {
    if (id !== currentId) return;
    const s = scriptById(id);
    if (!s) { showView('library'); renderLibrary(); return; } // it was deleted
    const keepY = y;
    loadScriptDom(s);
    relayout();
    y = Math.min(keepY, maxY);
    render();
    $('#hud-title').textContent = s.title;
    $('#wpm-readout').textContent = currentWpm() + ' wpm';
  }

  function loadScriptDom(s) {
    scroller.innerHTML = '';
    const paras = s.body.split(/\n{2,}/);
    for (const p of paras) {
      const el = document.createElement('p');
      el.innerHTML = p.split('\n').map(escapeHtml).join('<br>');
      scroller.appendChild(el);
    }
    activeEl = null;
  }

  function loadScript(id) {
    const s = scriptById(id);
    if (!s) return;
    currentId = id;
    settings.lastScriptId = id;
    persistSettings();
    $('#hud-title').textContent = s.title;
    $('#wpm-readout').textContent = currentWpm() + ' wpm';
    loadScriptDom(s);
    reset();
    relayout();
  }

  function escapeHtml(t) {
    return t.replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
  }

  function relayout() {
    if (!currentId) return;
    const focusPx = stage.clientHeight * settings.focusPct / 100;
    scroller.style.paddingTop    = focusPx + 'px';
    scroller.style.paddingBottom = stage.clientHeight + 'px';
    const contentH = scroller.scrollHeight - focusPx - stage.clientHeight;
    const words = wordCount(scriptById(currentId)?.body || '');
    pxPerWord = words > 0 ? Math.max(contentH / words, 0.1) : 1;
    maxY = Math.max(contentH, 0);
    render();
  }

  function currentWpm() {
    const s = scriptById(currentId);
    return (s && s.wpm) || settings.wpm;
  }
  function pxPerSec() { return (currentWpm() / 60) * pxPerWord; }

  function render() {
    const mirror = settings.mirror ? ' scaleX(-1)' : '';
    scroller.style.transform = `translateY(${-y}px)${mirror}`;
    markActiveParagraph();
  }

  // Highlight the paragraph currently under the focus band.
  function markActiveParagraph() {
    const focusPx = stage.clientHeight * settings.focusPct / 100;
    let found = null;
    for (const p of scroller.children) {
      const top = p.offsetTop - y;
      if (top <= focusPx && focusPx < top + p.offsetHeight) { found = p; break; }
      if (top > focusPx) break;
    }
    if (found !== activeEl) {
      if (activeEl) activeEl.classList.remove('active');
      if (found) found.classList.add('active');
      activeEl = found;
    }
  }

  /* Manual drag-to-scroll on the stage.
     Drag the text up or down with one finger anywhere on the screen;
     auto-scroll is held while the finger is down and resumes on release.
     Small movements (<10px) still count as taps for the tap zones. */
  const drag = { active: false, moved: false, lastY: 0, wasDrag: false };
  stage.addEventListener('pointerdown', (e) => {
    drag.active = true;
    drag.moved = false;
    drag.lastY = e.clientY;
    stage.setPointerCapture(e.pointerId);
  });
  stage.addEventListener('pointermove', (e) => {
    if (!drag.active) return;
    const dy = e.clientY - drag.lastY;
    if (!drag.moved && Math.abs(dy) < 10) return;
    drag.moved = true;
    drag.lastY = e.clientY;
    y = Math.min(maxY, Math.max(0, y - dy)); // finger up moves the script forward
    render();
  });
  const endDrag = () => {
    if (drag.moved) drag.wasDrag = true; // consumed by the next click
    drag.active = false;
    drag.moved = false;
  };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);

  function consumeDrag() {
    const was = drag.wasDrag;
    drag.wasDrag = false;
    return was;
  }

  function tick(t) {
    rafId = requestAnimationFrame(tick);
    const dt = Math.min((t - lastT) / 1000, 0.1);
    lastT = t;

    // Ease playFactor toward its target for smooth voice pause/resume.
    const target = playing ? (voice.enabled ? (voice.speaking ? 1 : 0) : 1) : 0;
    playFactor += (target - playFactor) * Math.min(1, dt * 5);
    if (Math.abs(target - playFactor) < 0.01) playFactor = target;

    if (playFactor > 0.005 && !drag.active) {
      y += pxPerSec() * playFactor * dt;
      if (y >= maxY) { y = maxY; setPlaying(false); toast('End of script'); }
      render();
    }
  }

  function startLoop() {
    if (rafId) return;
    lastT = performance.now();
    rafId = requestAnimationFrame(tick);
  }
  function stopLoop() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = null;
  }

  function setPlaying(v, { countdown = true } = {}) {
    if (cdActive) { cancelCountdown(); updatePlayUI(); return; } // tap during 3-2-1 aborts it
    if (v && y >= maxY) { y = 0; render(); }                     // play at the end restarts
    if (v && !playing && countdown && y < maxY) {
      runCountdown(() => { playing = true; hudSchedule(); updatePlayUI(); });
      updatePlayUI(true);
      return;
    }
    playing = v;
    if (!playing) hudShow();
    else hudSchedule();
    updatePlayUI();
  }

  function updatePlayUI(pending = false) {
    $('#btn-play').textContent = playing || pending ? '❚❚' : '▶';
    remoteHost.publishState();
  }

  let cdTimer = null, cdActive = false;
  function runCountdown(done) {
    const box = $('#countdown'), num = $('#countdown-num');
    let n = 3;
    cdActive = true;
    box.classList.remove('hidden');
    num.textContent = n;
    clearInterval(cdTimer);
    cdTimer = setInterval(() => {
      n--;
      if (n <= 0) { clearInterval(cdTimer); box.classList.add('hidden'); cdActive = false; done(); }
      else num.textContent = n;
    }, 1000);
  }
  function cancelCountdown() {
    clearInterval(cdTimer);
    cdActive = false;
    $('#countdown').classList.add('hidden');
  }

  function reset() {
    y = 0; playFactor = 0;
    cancelCountdown();
    playing = false;
    updatePlayUI();
    render();
    hudShow();
  }

  function nudgeSpeed(delta) {
    const s = scriptById(currentId);
    if (s) {
      s.wpm = Math.min(400, Math.max(40, (s.wpm || settings.wpm) + delta));
      persistScripts();
    } else {
      settings.wpm = Math.min(400, Math.max(40, settings.wpm + delta));
      persistSettings();
    }
    $('#wpm-readout').textContent = currentWpm() + ' wpm';
    remoteHost.publishState();
  }

  // Manual jump, used by the phone remote's scroll buttons: about two lines.
  function nudgeScroll(dir) {
    const lineH = settings.fontSize * (settings.lineHeight / 100);
    y = Math.min(maxY, Math.max(0, y + dir * lineH * 2));
    render();
  }

  function step(dir) { // prev/next script in library order
    const i = scriptIndex(currentId);
    if (i === -1) return;
    const j = i + dir;
    if (j < 0 || j >= scripts.length) { toast(dir > 0 ? 'Last script' : 'First script'); return; }
    loadScript(scripts[j].id);
    remoteHost.publishState();
  }

  /* HUD auto-hide */
  const hud = $('#prompter-hud');
  function hudShow() {
    hud.classList.remove('hud-hidden');
    hudSchedule();
  }
  function hudSchedule() {
    clearTimeout(hudTimer);
    if (playing) hudTimer = setTimeout(() => hud.classList.add('hud-hidden'), 3500);
  }
  hud.addEventListener('pointerdown', hudSchedule);

  window.addEventListener('resize', relayout);

  return {
    loadScript, relayout, reset, nudgeSpeed, nudgeScroll, step, render, consumeDrag, refreshIfLoaded,
    toggle: () => setPlaying(!playing),
    setPlaying,
    stop: () => { setPlaying(false, { countdown: false }); stopLoop(); voice.stop(); },
    start: () => startLoop(),
    get playing() { return playing; },
    get wpm() { return currentWpm(); },
    hudShow,
  };
})();

function openPrompter(id) {
  showView('prompter');
  prompter.loadScript(id);
  prompter.start();
  applyVisualSettings();
}

/* prompter buttons */
$('#prompter-exit').addEventListener('click', () => { showView('library'); renderLibrary(); });
$('#btn-play').addEventListener('click',    () => prompter.toggle());
$('#btn-restart').addEventListener('click', () => prompter.reset());
$('#btn-prev').addEventListener('click',    () => prompter.step(-1));
$('#btn-next').addEventListener('click',    () => prompter.step(1));
$('#btn-slower').addEventListener('click',  () => prompter.nudgeSpeed(-5));
$('#btn-faster').addEventListener('click',  () => prompter.nudgeSpeed(5));
$('#btn-mirror').addEventListener('click',  () => {
  settings.mirror = !settings.mirror;
  persistSettings(); applyVisualSettings(); prompter.render();
});
$('#btn-prompter-settings').addEventListener('click', () => openSheet('#sheet-settings'));

/* ------------------------------------------------------------ 9. Voice detection */

/*
 * VOICE-AWARE AUTO-SCROLL, IMPORTANT NOTE:
 * iPadOS Safari does not support the SpeechRecognition API, so this is NOT
 * word-level speech tracking. It is a pace/pause approximation: the mic level
 * (RMS from a Web Audio AnalyserNode) tells us whether the presenter is
 * currently speaking. While speaking, the prompter scrolls at the set WPM;
 * during silence it eases to a stop, and it eases back in when speech resumes.
 * The sensitivity slider maps to the RMS threshold. A short hang time keeps
 * natural mid-sentence breaths from pausing the scroll.
 */
const voice = (() => {
  let ctx = null, analyser = null, stream = null, buf = null;
  let enabled = false, speaking = false;
  let silenceSince = 0;
  const HANG_MS = 900;   // how long silence must last before pausing
  let meterRaf = null;

  function threshold() {
    // sensitivity 1..100  →  RMS threshold 0.09 (low sens) .. 0.006 (high sens)
    const s = settings.voiceSensitivity / 100;
    return 0.09 - s * 0.084;
  }

  async function start() {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
    } catch {
      toast('Microphone access was denied. Voice pause needs the mic.');
      return false;
    }
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    await ctx.resume(); // iOS requires resume inside a user gesture
    const src = ctx.createMediaStreamSource(stream);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    src.connect(analyser);
    buf = new Uint8Array(analyser.fftSize);
    enabled = true;
    speaking = false;
    silenceSince = performance.now();
    loop();
    return true;
  }

  function rms() {
    analyser.getByteTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) {
      const v = (buf[i] - 128) / 128;
      sum += v * v;
    }
    return Math.sqrt(sum / buf.length);
  }

  function loop() {
    if (!enabled) return;
    meterRaf = requestAnimationFrame(loop);
    const level = rms();
    const th = threshold();
    const now = performance.now();

    if (level > th) {
      speaking = true;
      silenceSince = now;
    } else if (now - silenceSince > HANG_MS) {
      speaking = false;
    }

    // dot in the HUD + meter in the settings sheet
    const dot = $('#voice-dot');
    dot.className = 'voice-dot ' + (speaking ? 'speaking' : 'silent');
    if (!$('#sheet-settings').classList.contains('hidden')) {
      $('#meter-fill').style.width = Math.min(level * 900, 100) + '%';
      $('#meter-thresh').style.left = Math.min(th * 900, 100) + '%';
    }
  }

  function stop() {
    enabled = false;
    if (meterRaf) cancelAnimationFrame(meterRaf);
    if (stream) stream.getTracks().forEach(t => t.stop());
    if (ctx) ctx.close();
    ctx = analyser = stream = null;
    $('#voice-dot').className = 'voice-dot off';
    $('#btn-voice').textContent = 'Voice pause: off';
    $('#btn-voice').classList.remove('primary');
  }

  return {
    get enabled() { return enabled; },
    get speaking() { return speaking; },
    async toggle() {
      if (enabled) { stop(); return; }
      if (await start()) {
        $('#btn-voice').textContent = 'Voice pause: on';
        $('#btn-voice').classList.add('primary');
        toast('Scroll now follows your voice: it pauses when you stop talking.');
      }
    },
    stop,
  };
})();

$('#btn-voice').addEventListener('click', async () => { await voice.toggle(); remoteHost.publishState(); });

/* ------------------------------------------------------ 10. Keyboard + tap zones */

/*
 * Bluetooth page-turner pedals present as keyboards and usually send
 * arrow keys, PgUp/PgDn, or space. All of those are mapped here.
 */
document.addEventListener('keydown', (e) => {
  if ($('#view-prompter').classList.contains('hidden')) return;
  if (e.target.matches('input, textarea')) return;
  const k = e.key;
  if (k === ' ' || k === 'Enter' || k === 'PageDown') { e.preventDefault(); prompter.toggle(); }
  else if (k === 'PageUp')     { e.preventDefault(); prompter.reset(); }
  else if (k === 'ArrowUp')    { e.preventDefault(); prompter.nudgeSpeed(5); }
  else if (k === 'ArrowDown')  { e.preventDefault(); prompter.nudgeSpeed(-5); }
  else if (k === 'ArrowLeft')  { e.preventDefault(); prompter.step(-1); }
  else if (k === 'ArrowRight') { e.preventDefault(); prompter.step(1); }
  else if (k === 'Escape')     { showView('library'); renderLibrary(); }
});

/* Large tap zones: left third slower, center play/pause, right third faster.
   A drag that just ended must not fire as a tap. */
$('#tap-toggle').addEventListener('click', () => { if (prompter.consumeDrag()) return; prompter.toggle(); prompter.hudShow(); });
$('#tap-slower').addEventListener('click', () => { if (prompter.consumeDrag()) return; prompter.nudgeSpeed(-5); });
$('#tap-faster').addEventListener('click', () => { if (prompter.consumeDrag()) return; prompter.nudgeSpeed(5); });
$('#countdown').addEventListener('click', () => prompter.toggle()); // tap the 3-2-1 to abort

/* ------------------------------------------------------------ 11. Phone remote */

/*
 * The remote runs over MQTT-over-WebSocket through a public broker
 * (broker.emqx.io). Both devices join a topic derived from a random
 * 6-character pairing code, so no server of your own is needed and the
 * app can still be hosted on plain static hosting like GitHub Pages.
 * The mqtt.js and QR libraries load lazily from a CDN only when pairing
 * is opened; the service worker caches them after first use.
 * Note: the remote needs internet on both devices. Everything else in
 * the app works fully offline.
 */
const BROKER = 'wss://broker.emqx.io:8084/mqtt';
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/* End-to-end encryption for library sync: the relay is public, so script
   text is AES-GCM encrypted with a key derived from the pairing code.
   Only devices that know the code can read it. */
async function keyFromCode(code) {
  const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('cueprompt:' + code));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
function b64(buf) { return btoa(String.fromCharCode(...new Uint8Array(buf))); }
function unb64(str) { return Uint8Array.from(atob(str), c => c.charCodeAt(0)); }
async function encJSON(key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(JSON.stringify(obj));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data);
  return b64(iv) + '.' + b64(ct);
}
async function decJSON(key, str) {
  try {
    const [ivB, ctB] = str.split('.');
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(ivB) }, key, unb64(ctB));
    return JSON.parse(new TextDecoder().decode(pt));
  } catch { return null; }
}

function loadScriptTag(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = rej;
    document.head.appendChild(s);
  });
}
async function ensureMqtt() {
  if (!window.mqtt) await loadScriptTag('https://unpkg.com/mqtt@5.10.1/dist/mqtt.min.js');
}
async function ensureQR() {
  if (!window.QRCode) await loadScriptTag('https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js');
}
async function ensurePdfJs() {
  if (!window.pdfjsLib) {
    await loadScriptTag('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js');
    pdfjsLib.GlobalWorkerOptions.workerSrc =
      'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  }
}

/* --- host side (the iPad) --- */
const remoteHost = (() => {
  let client = null, code = null, key = null;

  async function open() {
    openSheet('#sheet-pair');
    if (client) return; // already paired this session
    code = Array.from({ length: 6 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
    key = await keyFromCode(code);
    $('#pair-code').textContent = code;
    const url = location.origin + location.pathname + '?remote=' + code;
    $('#pair-url').textContent = url;
    $('#pair-status').textContent = 'connecting to relay…';

    try {
      await ensureQR();
      $('#qr').innerHTML = '';
      new QRCode($('#qr'), { text: url, width: 190, height: 190, correctLevel: QRCode.CorrectLevel.M });
    } catch { $('#qr').textContent = 'QR unavailable offline'; }

    try {
      await ensureMqtt();
      client = mqtt.connect(BROKER, { clientId: 'cue_host_' + uid(), clean: true });
      client.on('connect', () => {
        client.subscribe(`cueprompt/${code}/cmd`);
        client.subscribe(`cueprompt/${code}/lib/cmd`);
        $('#pair-status').textContent = 'ready · waiting for a device';
        publishState();
        publishLibrary();
      });
      client.on('message', async (topic, payload) => {
        if (topic.endsWith('/lib/cmd')) {
          const op = await decJSON(key, payload.toString());
          if (op) applyLibOp(op);
          return;
        }
        let msg; try { msg = JSON.parse(payload.toString()); } catch { return; }
        if (msg.t === 'hello')   { $('#pair-status').textContent = 'device connected ✓'; toast('Remote connected'); publishState(); publishLibrary(); }
        if (msg.t === 'toggle')  prompter.toggle();
        if (msg.t === 'speed')   prompter.nudgeSpeed(msg.v);
        if (msg.t === 'scroll')  prompter.nudgeScroll(msg.v > 0 ? 1 : -1);
        if (msg.t === 'next')    prompter.step(1);
        if (msg.t === 'prev')    prompter.step(-1);
        if (msg.t === 'restart') prompter.reset();
        if (msg.t === 'load' && scriptById(msg.v)) { openPrompter(msg.v); }
        if (msg.t === 'voice')   {
          // Note: if mic permission was never granted, iPadOS may require
          // one local tap on the Voice button first; after that, the remote
          // can toggle it freely.
          await voice.toggle();
          publishState();
        }
      });
      client.on('error', () => { $('#pair-status').textContent = 'relay connection failed (internet needed)'; });
    } catch {
      $('#pair-status').textContent = 'could not load the relay library (internet needed once)';
    }
  }

  /* Library operations coming from a paired computer. */
  function applyLibOp(op) {
    if (op.t === 'pull') { publishLibrary(); return; }
    if (op.t === 'upsert' && op.script) {
      const inc = op.script;
      const s = scriptById(inc.id);
      if (s) { s.title = inc.title; s.body = inc.body; s.wpm = inc.wpm; }
      else scripts.unshift({ id: inc.id || uid(), title: inc.title || 'Untitled', body: inc.body || '', wpm: inc.wpm, created: Date.now() });
      prompter.refreshIfLoaded(inc.id);
    }
    if (op.t === 'delete' && Array.isArray(op.ids)) {
      scripts = scripts.filter(s => !op.ids.includes(s.id));
      op.ids.forEach(id => prompter.refreshIfLoaded(id));
    }
    if (op.t === 'reorder' && Array.isArray(op.ids)) {
      const map = new Map(scripts.map(s => [s.id, s]));
      const next = op.ids.map(id => map.get(id)).filter(Boolean);
      scripts.forEach(s => { if (!op.ids.includes(s.id)) next.push(s); });
      scripts = next;
    }
    if (op.t === 'setwpm' && Array.isArray(op.ids)) {
      const v = Math.min(400, Math.max(40, op.v | 0));
      scripts.forEach(s => { if (op.ids.includes(s.id)) s.wpm = v; });
      if (op.ids.includes(settings.lastScriptId)) $('#wpm-readout').textContent = prompter.wpm + ' wpm';
    }
    persistScripts(); // persists + republishes the library
    if (!$('#view-library').classList.contains('hidden')) renderLibrary();
    publishState();
  }

  function publishState() {
    if (!client || !client.connected) return;
    const s = scriptById(settings.lastScriptId);
    client.publish(`cueprompt/${code}/state`, JSON.stringify({
      title: s ? s.title : '', wpm: prompter.wpm, playing: prompter.playing, voice: voice.enabled,
    }), { retain: true });
  }

  let libTimer = null;
  function publishLibrary() {
    if (!client || !client.connected || !key) return;
    clearTimeout(libTimer); // debounce rapid edits
    libTimer = setTimeout(async () => {
      const payload = await encJSON(key, {
        scripts: scripts.map(s => ({ id: s.id, title: s.title, body: s.body, wpm: s.wpm })),
      });
      client.publish(`cueprompt/${code}/lib/state`, payload, { retain: true });
    }, 250);
  }

  return { open, publishState, publishLibrary };
})();

$('#btn-pair').addEventListener('click', () => remoteHost.open());

/* --- controller side (phone remote and/or computer manager) --- */
async function startRemote(prefillCode) {
  showView('remote');
  const codeInput = $('#remote-code');
  if (prefillCode) codeInput.value = prefillCode;

  let send = () => {};
  let sendLib = async () => {};
  let libScripts = [];   // mirrored copy of the iPad's library
  let editingLibId = null;

  function switchTab(name) {
    $$('#ctl-tabs .tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
    $('#remote-controls').classList.toggle('hidden', name !== 'remote');
    $('#manage-panel').classList.toggle('hidden', name !== 'manage');
  }
  $$('#ctl-tabs .tab').forEach(t => t.addEventListener('click', () => switchTab(t.dataset.tab)));

  function renderManageList() {
    const list = $('#m-list');
    list.innerHTML = '';
    $('#m-status').textContent = `${libScripts.length} script${libScripts.length === 1 ? '' : 's'} on the iPad`;
    libScripts.forEach((s, i) => {
      const words = wordCount(s.body);
      const wpm = s.wpm || 140;
      const li = document.createElement('li');
      li.className = 'script-card';
      li.innerHTML = `
        <span class="script-cue"></span>
        <div class="script-main">
          <div class="script-title"></div>
          <div class="script-meta">${words} words · ~${fmtDuration(words, wpm)} at ${wpm} wpm</div>
        </div>
        <div class="script-actions">
          <button class="icon-btn" data-act="load"  title="Load on the iPad">▶</button>
          <button class="icon-btn" data-act="edit"  title="Edit">✎</button>
          <button class="icon-btn" data-act="wpm"   title="Set speed">wpm</button>
          <button class="icon-btn" data-act="up"    title="Move up" ${i === 0 ? 'disabled' : ''}>↑</button>
          <button class="icon-btn" data-act="down"  title="Move down" ${i === libScripts.length - 1 ? 'disabled' : ''}>↓</button>
          <button class="icon-btn" data-act="delete" title="Delete">✕</button>
        </div>`;
      li.querySelector('.script-title').textContent = s.title || 'Untitled';
      li.addEventListener('click', async (e) => {
        const act = e.target.dataset.act;
        if (!act) return;
        if (act === 'load')  send('load', s.id);
        if (act === 'edit')  openLibEditor(s);
        if (act === 'wpm') {
          const raw = prompt(`Reading speed (wpm) for "${s.title}":`, wpm);
          if (raw !== null) await sendLib({ t: 'setwpm', ids: [s.id], v: parseInt(raw, 10) || wpm });
        }
        if (act === 'delete' && confirm(`Delete "${s.title}" from the iPad?`)) await sendLib({ t: 'delete', ids: [s.id] });
        if (act === 'up' && i > 0) {
          const ids = libScripts.map(x => x.id);
          [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]];
          await sendLib({ t: 'reorder', ids });
        }
        if (act === 'down' && i < libScripts.length - 1) {
          const ids = libScripts.map(x => x.id);
          [ids[i + 1], ids[i]] = [ids[i], ids[i + 1]];
          await sendLib({ t: 'reorder', ids });
        }
      });
      list.appendChild(li);
    });
  }

  function openLibEditor(s) {
    editingLibId = s ? s.id : null;
    $('#m-title').value = s ? s.title : '';
    $('#m-body').value  = s ? s.body : '';
    $('#m-wpm').value   = s ? (s.wpm || 140) : 140;
    $('#m-editor').classList.remove('hidden');
    $('#m-list').classList.add('hidden');
    $('#m-title').focus();
  }
  function closeLibEditor() {
    $('#m-editor').classList.add('hidden');
    $('#m-list').classList.remove('hidden');
    editingLibId = null;
  }
  $('#m-new').addEventListener('click', () => openLibEditor(null));
  $('#m-cancel').addEventListener('click', closeLibEditor);
  $('#m-save').addEventListener('click', async () => {
    const body = $('#m-body').value;
    if (!body.trim()) { toast('The script is empty.'); return; }
    await sendLib({
      t: 'upsert',
      script: {
        id: editingLibId || uid(),
        title: $('#m-title').value.trim() || 'Untitled',
        body,
        wpm: Math.min(400, Math.max(40, parseInt($('#m-wpm').value, 10) || 140)),
      },
    });
    closeLibEditor();
    toast('Saved to the iPad');
  });

  async function connect() {
    const code = codeInput.value.trim().toUpperCase();
    if (code.length !== 6) { toast('Enter the 6-character code.'); return; }
    $('#remote-status').textContent = 'connecting…';
    try { await ensureMqtt(); }
    catch { $('#remote-status').textContent = 'offline'; toast('Internet is needed for the remote.'); return; }

    const key = await keyFromCode(code);
    const client = mqtt.connect(BROKER, { clientId: 'cue_ctl_' + uid(), clean: true });
    send = (t, v) => client.publish(`cueprompt/${code}/cmd`, JSON.stringify({ t, v }));
    sendLib = async (op) => client.publish(`cueprompt/${code}/lib/cmd`, await encJSON(key, op));

    client.on('connect', () => {
      client.subscribe(`cueprompt/${code}/state`);
      client.subscribe(`cueprompt/${code}/lib/state`);
      send('hello');
      $('#remote-status').textContent = 'connected';
      $('#remote-pairing').classList.add('hidden');
      $('#ctl-tabs').classList.remove('hidden');
      switchTab('remote');
    });
    client.on('message', async (topic, payload) => {
      if (topic.endsWith('/lib/state')) {
        const lib = await decJSON(key, payload.toString());
        if (lib && Array.isArray(lib.scripts)) { libScripts = lib.scripts; renderManageList(); }
        return;
      }
      let st; try { st = JSON.parse(payload.toString()); } catch { return; }
      $('#remote-title').textContent = st.title || 'No script loaded';
      $('#remote-wpm').textContent = `${st.wpm} wpm · ${st.playing ? 'playing' : 'paused'} · voice ${st.voice ? 'on' : 'off'}`;
      $('#r-toggle').textContent = st.playing ? '❚❚ Pause' : '▶ Play';
      $('#r-voice').textContent = st.voice ? '🎙 Voice pause: on' : '🎙 Voice pause: off';
      $('#r-voice').classList.toggle('primary', !!st.voice);
    });
    client.on('close', () => { $('#remote-status').textContent = 'reconnecting…'; });

    $('#r-toggle').onclick  = () => send('toggle');
    $('#r-slower').onclick  = () => send('speed', -5);
    $('#r-faster').onclick  = () => send('speed', 5);
    $('#r-up').onclick      = () => send('scroll', -1);
    $('#r-down').onclick    = () => send('scroll', 1);
    $('#r-voice').onclick   = () => send('voice');
    $('#r-prev').onclick    = () => send('prev');
    $('#r-next').onclick    = () => send('next');
    $('#r-restart').onclick = () => send('restart');

    /* Desktop keyboard shortcuts (a computer is a remote too). */
    document.addEventListener('keydown', (e) => {
      if ($('#view-remote').classList.contains('hidden')) return;
      if (e.target.matches('input, textarea')) return;
      const k = e.key;
      if (k === ' ')            { e.preventDefault(); send('toggle'); }
      else if (k === 'ArrowUp')   { e.preventDefault(); send('speed', 5); }
      else if (k === 'ArrowDown') { e.preventDefault(); send('speed', -5); }
      else if (k === 'ArrowLeft') { e.preventDefault(); send('prev'); }
      else if (k === 'ArrowRight'){ e.preventDefault(); send('next'); }
      else if (k === 'r' || k === 'R') send('restart');
    });
  }

  $('#remote-connect').addEventListener('click', connect);
  codeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') connect(); });
  if (prefillCode) connect();
}

/* --------------------------------------------------------- 12. Speed reader (RSVP) */

/*
 * One word at a time, spreeder-style. Words are shown with their optimal
 * recognition point (the pivot letter) fixed under the amber guides.
 * Delays: base = 60000/wpm ms, stretched for punctuation, paragraph breaks,
 * and long words. Words or phrases from the pause list hard-stop the reader
 * and open a context panel showing the original surrounding text (with the
 * PDF page number when known), so a mention like "figure 3" can be checked
 * against the source before resuming.
 */
const reader = (() => {
  const LS_READER = 'cue.reader.v1';
  const state = Object.assign(
    { docs: [], wpm: 300, pauseWords: 'figure, table' },
    loadJSON(LS_READER, {})
  );
  function persist() { saveJSON(LS_READER, state); }

  let tokens = [];      // [{w, page}]
  let idx = 0;
  let playing = false;
  let timer = null;
  let currentDoc = null;
  let flaggedPause = false;

  const norm = (w) => w.replace(/[^\p{L}\p{N}''-]/gu, '').toLowerCase();

  function pausePhrases() {
    return state.pauseWords.split(',')
      .map(p => p.trim().toLowerCase()).filter(Boolean)
      .map(p => p.split(/\s+/).map(norm).filter(Boolean))
      .filter(p => p.length);
  }

  /* ---- documents ---- */
  function renderDocs() {
    const list = $('#reader-docs');
    list.innerHTML = '';
    $('#reader-empty').classList.toggle('hidden', state.docs.length > 0);
    state.docs.forEach((d, i) => {
      const words = wordCount(d.text.replace(/\f/g, ' '));
      const li = document.createElement('li');
      li.className = 'script-card';
      li.innerHTML = `
        <span class="script-cue"></span>
        <div class="script-main">
          <div class="script-title"></div>
          <div class="script-meta">${words} words · ~${Math.ceil(words / state.wpm)} min at ${state.wpm} wpm${d.pdf ? ' · PDF' : ''}</div>
        </div>
        <div class="script-actions">
          <button class="icon-btn" data-act="delete" title="Delete">✕</button>
        </div>`;
      li.querySelector('.script-title').textContent = d.title;
      li.querySelector('.script-main').addEventListener('click', () => openDoc(d));
      li.querySelector('[data-act=delete]').addEventListener('click', (e) => {
        e.stopPropagation();
        if (confirm(`Delete "${d.title}" from the reader?`)) { state.docs.splice(i, 1); persist(); renderDocs(); }
      });
      list.appendChild(li);
    });
  }

  function addDoc(title, text, pdf = false) {
    state.docs.unshift({ id: uid(), title, text, pdf });
    try { persist(); }
    catch { toast('That document is too large to store; it will work for this session only.'); }
    renderDocs();
  }

  /* ---- tokenizing ---- */
  function openDoc(doc) {
    currentDoc = doc;
    tokens = [];
    const pages = doc.text.split('\f');
    pages.forEach((pageText, p) => {
      // Paragraph breaks become a marker token for a longer pause.
      const chunks = pageText.split(/\n{2,}/);
      chunks.forEach((chunk, ci) => {
        for (const w of chunk.split(/\s+/)) if (w) tokens.push({ w, page: doc.pdf ? p + 1 : 0 });
        if (ci < chunks.length - 1 && tokens.length) tokens[tokens.length - 1].parBreak = true;
      });
    });
    if (!tokens.length) { toast('This document has no readable text.'); return; }
    idx = 0;
    $('#rsvp-scrub').max = tokens.length - 1;
    $('#reader-home').classList.add('hidden');
    $('#reader-stage').classList.remove('hidden');
    setPlaying(false);
    showWord();
    updateWpmUI();
  }

  /* ---- RSVP display ---- */
  function pivotIndex(len) {
    if (len <= 1) return 0;
    if (len <= 5) return 1;
    if (len <= 9) return 2;
    if (len <= 13) return 3;
    return 4;
  }
  function showWord() {
    const t = tokens[idx];
    if (!t) return;
    const w = t.w;
    const p = pivotIndex(norm(w).length || w.length);
    $('#rsvp-pre').textContent   = w.slice(0, p);
    $('#rsvp-pivot').textContent = w.slice(p, p + 1);
    $('#rsvp-post').textContent  = w.slice(p + 1);
    $('#rsvp-scrub').value = idx;
    if (!playing) showContext();
  }

  function delayFor(t) {
    let d = 60000 / state.wpm;
    const w = t.w;
    if (/[,;:]$/.test(w)) d *= 1.7;
    if (/[.!?…]["')\]]?$/.test(w)) d *= 2.3;
    if (t.parBreak) d *= 2.6;
    if (norm(w).length > 9) d *= 1.3;
    return d;
  }

  /* Hard pause when the word just shown completes a flagged phrase. */
  function hitsPauseList() {
    for (const phrase of pausePhrases()) {
      const L = phrase.length;
      if (idx + 1 < L) continue;
      let match = true;
      for (let k = 0; k < L; k++) {
        if (norm(tokens[idx - L + 1 + k].w) !== phrase[k]) { match = false; break; }
      }
      if (match) return true;
    }
    return false;
  }

  function stepLoop() {
    if (!playing) return;
    showWord();
    if (hitsPauseList()) {
      flaggedPause = true;
      setPlaying(false);
      return;
    }
    const d = delayFor(tokens[idx]);
    if (idx >= tokens.length - 1) { setPlaying(false); toast('End of document'); return; }
    timer = setTimeout(() => { idx++; stepLoop(); }, d);
  }

  function setPlaying(v) {
    playing = v;
    clearTimeout(timer);
    $('#rsvp-play').textContent = playing ? '❚❚' : '▶';
    $('#rsvp-flag').classList.toggle('hidden', !(flaggedPause && !playing));
    if (playing) {
      flaggedPause = false;
      $('#rsvp-context').classList.add('hidden');
      if (idx >= tokens.length - 1) idx = 0;
      stepLoop();
    } else {
      showContext();
    }
  }

  /* Original-text context around the current word, shown while paused. */
  function showContext() {
    if (!tokens.length) return;
    const box = $('#rsvp-context');
    const a = Math.max(0, idx - 30), b = Math.min(tokens.length, idx + 31);
    const parts = [];
    if (tokens[idx].page) parts.push(`<span class="ctx-page">page ${tokens[idx].page} of the PDF</span>`);
    const words = [];
    for (let k = a; k < b; k++) {
      const safe = tokens[k].w.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
      words.push(k === idx ? `<mark>${safe}</mark>` : safe);
    }
    parts.push((a > 0 ? '… ' : '') + words.join(' ') + (b < tokens.length ? ' …' : ''));
    box.innerHTML = parts.join('');
    box.classList.remove('hidden');
    const m = box.querySelector('mark');
    if (m) m.scrollIntoView({ block: 'center' });
  }

  function seek(delta) {
    idx = Math.min(tokens.length - 1, Math.max(0, idx + delta));
    showWord();
    if (!playing) showContext();
  }
  function updateWpmUI() { $('#rsvp-wpm').textContent = state.wpm + ' wpm'; }
  function nudgeWpm(d) {
    state.wpm = Math.min(900, Math.max(100, state.wpm + d));
    persist(); updateWpmUI(); renderDocs();
  }

  /* ---- imports ---- */
  async function importPdf(file) {
    toast('Extracting text from the PDF…', 6000);
    try {
      await ensurePdfJs();
      const data = await file.arrayBuffer();
      const pdf = await pdfjsLib.getDocument({ data }).promise;
      let text = '';
      for (let p = 1; p <= pdf.numPages; p++) {
        const page = await pdf.getPage(p);
        const tc = await page.getTextContent();
        text += tc.items.map(it => it.str).join(' ').replace(/\s+/g, ' ').trim();
        if (p < pdf.numPages) text += '\f';
      }
      if (!text.replace(/\f/g, '').trim()) {
        toast('No selectable text found. Scanned PDFs need OCR, which this app does not do.');
        return;
      }
      addDoc(file.name.replace(/\.pdf$/i, ''), text, true);
      toast(`Imported ${pdf.numPages} page${pdf.numPages > 1 ? 's' : ''}`);
    } catch {
      toast('Could not read that PDF (internet is needed once to load the PDF engine).');
    }
  }

  /* ---- wiring ---- */
  $('#reader-back').addEventListener('click', () => { showView('library'); renderLibrary(); });
  $('#rsvp-exit').addEventListener('click', () => {
    setPlaying(false);
    $('#reader-stage').classList.add('hidden');
    $('#reader-home').classList.remove('hidden');
    renderDocs();
  });
  $('#rsvp-play').addEventListener('click', () => setPlaying(!playing));
  $('#rsvp-box').addEventListener('click', () => setPlaying(!playing));
  $('#rsvp-restart').addEventListener('click', () => { idx = 0; setPlaying(false); showWord(); });
  $('#rsvp-back').addEventListener('click', () => seek(-10));
  $('#rsvp-fwd').addEventListener('click', () => seek(10));
  $('#rsvp-slower').addEventListener('click', () => nudgeWpm(-25));
  $('#rsvp-faster').addEventListener('click', () => nudgeWpm(25));
  $('#rsvp-scrub').addEventListener('input', (e) => {
    setPlaying(false);
    idx = Number(e.target.value);
    showWord(); showContext();
  });

  $('#reader-pausewords').value = state.pauseWords;
  $('#reader-pausewords').addEventListener('input', (e) => { state.pauseWords = e.target.value; persist(); });

  $('#reader-import-pdf').addEventListener('click', () => $('#reader-file-pdf').click());
  $('#reader-file-pdf').addEventListener('change', async (e) => {
    if (e.target.files[0]) await importPdf(e.target.files[0]);
    e.target.value = '';
  });
  $('#reader-import-txt').addEventListener('click', () => $('#reader-file-txt').click());
  $('#reader-file-txt').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (f) addDoc(f.name.replace(/\.txt$/i, ''), (await f.text()).replace(/\r\n?/g, '\n'));
    e.target.value = '';
  });
  $('#reader-from-lib').addEventListener('click', () => {
    if (!scripts.length) { toast('The script library is empty.'); return; }
    const names = scripts.map((s, i) => `${i + 1}. ${s.title}`).join('\n');
    const raw = prompt('Copy which script into the reader?\n\n' + names, '1');
    if (raw === null) return;
    const s = scripts[parseInt(raw, 10) - 1];
    if (!s) { toast('No script with that number.'); return; }
    addDoc(s.title, s.body);
  });

  document.addEventListener('keydown', (e) => {
    if ($('#view-reader').classList.contains('hidden')) return;
    if ($('#reader-stage').classList.contains('hidden')) return;
    if (e.target.matches('input, textarea')) return;
    if (e.key === ' ')            { e.preventDefault(); setPlaying(!playing); }
    else if (e.key === 'ArrowLeft')  { e.preventDefault(); seek(-10); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); seek(10); }
    else if (e.key === 'ArrowUp')    { e.preventDefault(); nudgeWpm(25); }
    else if (e.key === 'ArrowDown')  { e.preventDefault(); nudgeWpm(-25); }
  });

  return {
    open() { renderDocs(); updateWpmUI(); showView('reader'); },
    stop() { setPlaying(false); },
  };
})();

$('#btn-reader').addEventListener('click', () => reader.open());

/* --------------------------------------------------------- 13. Settings wiring */

function bindRange(id, key, after) {
  const el = $(id);
  el.value = settings[key];
  el.addEventListener('input', () => {
    settings[key] = Number(el.value);
    persistSettings();
    applyVisualSettings();
    if (after) after();
  });
}
bindRange('#set-fontsize',   'fontSize');
bindRange('#set-lineheight', 'lineHeight');
bindRange('#set-focus',      'focusPct');
bindRange('#set-sens',       'voiceSensitivity');

$('#set-textcolor').value = settings.textColor;
$('#set-bgcolor').value   = settings.bgColor;
$('#set-textcolor').addEventListener('input', (e) => { settings.textColor = e.target.value; persistSettings(); applyVisualSettings(); });
$('#set-bgcolor').addEventListener('input',   (e) => { settings.bgColor   = e.target.value; persistSettings(); applyVisualSettings(); });

$('#set-fade').checked = settings.fadeOutside;
$('#set-fade').addEventListener('change', (e) => { settings.fadeOutside = e.target.checked; persistSettings(); applyVisualSettings(); });

$$('#sheet-settings [data-preset]').forEach(b => b.addEventListener('click', () => {
  Object.assign(settings, PRESETS[b.dataset.preset]);
  $('#set-textcolor').value = settings.textColor;
  $('#set-bgcolor').value   = settings.bgColor;
  persistSettings(); applyVisualSettings();
}));

$('#btn-settings').addEventListener('click', () => openSheet('#sheet-settings'));
$('#btn-new').addEventListener('click', () => openEditor(null));
$('#library-empty').addEventListener('click', (e) => {
  if (e.target.dataset.action === 'new') openEditor(null);
  if (e.target.dataset.action === 'import') openSheet('#sheet-import');
});

/* ------------------------------------------------------------------ 14. Init */

(function init() {
  applyVisualSettings();

  const params = new URLSearchParams(location.search);
  if (params.has('remote')) {
    const c = params.get('remote');
    startRemote(c && c.length === 6 ? c : '');
  } else {
    if (!scripts.length) {
      scripts.push({
        id: uid(),
        title: 'Welcome to Cue',
        body:
`This is your teleprompter.

Tap the big play button, or press space, to start scrolling after a three second countdown.

The amber band across the screen is your reading line. Keep your eyes there; the text comes to you.

Turn on voice pause and the scroll will stop whenever you stop talking, then pick up again when you speak.

Open Settings to change the font size, colors, focus band position, and mirror mode for beam-splitter glass.

Import a .txt file with several scripts separated by "---" or "### Title" lines to build your library in one go.`,
        created: Date.now(),
      });
      persistScripts();
    }
    renderLibrary();
    showView('library');
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
