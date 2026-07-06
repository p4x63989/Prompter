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
  $('#wpm-readout').textContent    = settings.wpm + ' wpm';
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
function persistScripts() { saveJSON(LS_SCRIPTS, scripts); }
function scriptById(id) { return scripts.find(s => s.id === id); }
function scriptIndex(id) { return scripts.findIndex(s => s.id === id); }

/* ------------------------------------------------------------------ 4. Views */

const VIEWS = ['library', 'editor', 'prompter', 'remote'];
function showView(name) {
  VIEWS.forEach(v => $('#view-' + v).classList.toggle('hidden', v !== name));
  if (name !== 'prompter') prompter.stop();
}
function openSheet(id)  { $(id).classList.remove('hidden'); }
function closeSheet(id) { $(id).classList.add('hidden'); }
$$('.sheet [data-close]').forEach(b =>
  b.addEventListener('click', () => b.closest('.sheet').classList.add('hidden')));

/* ------------------------------------------------------------------ 5. Library rendering */

function renderLibrary() {
  const list = $('#library-list');
  list.innerHTML = '';
  $('#library-empty').classList.toggle('hidden', scripts.length > 0);

  scripts.forEach((s, i) => {
    const li = document.createElement('li');
    li.className = 'script-card' + (s.id === settings.lastScriptId ? ' playing' : '');

    const words = wordCount(s.body);
    li.innerHTML = `
      <span class="script-cue"></span>
      <div class="script-main">
        <div class="script-title"></div>
        <div class="script-meta">${words} words · ~${fmtDuration(words, settings.wpm)} at ${settings.wpm} wpm</div>
      </div>
      <div class="script-actions">
        <button class="icon-btn" data-act="rename" title="Rename">Aa</button>
        <button class="icon-btn" data-act="edit"   title="Edit text">✎</button>
        <button class="icon-btn" data-act="up"     title="Move up" ${i === 0 ? 'disabled' : ''}>↑</button>
        <button class="icon-btn" data-act="down"   title="Move down" ${i === scripts.length - 1 ? 'disabled' : ''}>↓</button>
        <button class="icon-btn" data-act="delete" title="Delete">✕</button>
      </div>`;
    li.querySelector('.script-title').textContent = s.title || 'Untitled';

    li.querySelector('.script-main').addEventListener('click', () => openPrompter(s.id));
    li.querySelector('.script-actions').addEventListener('click', (e) => {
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

$('#btn-import').addEventListener('click', () => openSheet('#sheet-import'));
$('#import-choose').addEventListener('click', () => $('#file-input').click());
$('#file-input').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const text = await file.text();
  const found = parseMultiScriptTxt(text, file.name);
  closeSheet('#sheet-import');
  e.target.value = '';
  if (!found.length) { toast('No scripts found in that file.'); return; }
  for (const f of found) scripts.push({ id: uid(), title: f.title, body: f.body, created: Date.now() });
  persistScripts();
  renderLibrary();
  toast(`Imported ${found.length} script${found.length > 1 ? 's' : ''}`);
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

  function loadScript(id) {
    const s = scriptById(id);
    if (!s) return;
    currentId = id;
    settings.lastScriptId = id;
    persistSettings();
    $('#hud-title').textContent = s.title;

    // Render paragraphs, preserving the script's blank-line structure.
    scroller.innerHTML = '';
    const paras = s.body.split(/\n{2,}/);
    for (const p of paras) {
      const el = document.createElement('p');
      el.innerHTML = p.split('\n').map(escapeHtml).join('<br>');
      scroller.appendChild(el);
    }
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

  function pxPerSec() { return (settings.wpm / 60) * pxPerWord; }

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

  function tick(t) {
    rafId = requestAnimationFrame(tick);
    const dt = Math.min((t - lastT) / 1000, 0.1);
    lastT = t;

    // Ease playFactor toward its target for smooth voice pause/resume.
    const target = playing ? (voice.enabled ? (voice.speaking ? 1 : 0) : 1) : 0;
    playFactor += (target - playFactor) * Math.min(1, dt * 5);
    if (Math.abs(target - playFactor) < 0.01) playFactor = target;

    if (playFactor > 0.005) {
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
    settings.wpm = Math.min(400, Math.max(40, settings.wpm + delta));
    persistSettings();
    $('#wpm-readout').textContent = settings.wpm + ' wpm';
    remoteHost.publishState();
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
    loadScript, relayout, reset, nudgeSpeed, step, render,
    toggle: () => setPlaying(!playing),
    setPlaying,
    stop: () => { setPlaying(false, { countdown: false }); stopLoop(); voice.stop(); },
    start: () => startLoop(),
    get playing() { return playing; },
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

$('#btn-voice').addEventListener('click', () => voice.toggle());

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

/* Large tap zones: left third slower, center play/pause, right third faster. */
$('#tap-toggle').addEventListener('click', () => { prompter.toggle(); prompter.hudShow(); });
$('#tap-slower').addEventListener('click', () => prompter.nudgeSpeed(-5));
$('#tap-faster').addEventListener('click', () => prompter.nudgeSpeed(5));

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

/* --- host side (the iPad) --- */
const remoteHost = (() => {
  let client = null, code = null;

  async function open() {
    openSheet('#sheet-pair');
    if (client) return; // already paired this session
    code = Array.from({ length: 6 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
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
        $('#pair-status').textContent = 'ready · waiting for the phone';
        publishState();
      });
      client.on('message', (_t, payload) => {
        let msg; try { msg = JSON.parse(payload.toString()); } catch { return; }
        if (msg.t === 'hello')   { $('#pair-status').textContent = 'phone connected ✓'; toast('Remote connected'); publishState(); }
        if (msg.t === 'toggle')  prompter.toggle();
        if (msg.t === 'speed')   prompter.nudgeSpeed(msg.v);
        if (msg.t === 'next')    prompter.step(1);
        if (msg.t === 'prev')    prompter.step(-1);
        if (msg.t === 'restart') prompter.reset();
      });
      client.on('error', () => { $('#pair-status').textContent = 'relay connection failed (internet needed)'; });
    } catch {
      $('#pair-status').textContent = 'could not load the relay library (internet needed once)';
    }
  }

  function publishState() {
    if (!client || !client.connected) return;
    const s = scriptById(settings.lastScriptId);
    client.publish(`cueprompt/${code}/state`, JSON.stringify({
      title: s ? s.title : '', wpm: settings.wpm, playing: prompter.playing,
    }), { retain: true });
  }

  return { open, publishState };
})();

$('#btn-pair').addEventListener('click', () => remoteHost.open());

/* --- remote side (the phone) --- */
async function startRemote(prefillCode) {
  showView('remote');
  const codeInput = $('#remote-code');
  if (prefillCode) codeInput.value = prefillCode;

  async function connect() {
    const code = codeInput.value.trim().toUpperCase();
    if (code.length !== 6) { toast('Enter the 6-character code.'); return; }
    $('#remote-status').textContent = 'connecting…';
    try { await ensureMqtt(); }
    catch { $('#remote-status').textContent = 'offline'; toast('Internet is needed for the remote.'); return; }

    const client = mqtt.connect(BROKER, { clientId: 'cue_rem_' + uid(), clean: true });
    const send = (t, v) => client.publish(`cueprompt/${code}/cmd`, JSON.stringify({ t, v }));

    client.on('connect', () => {
      client.subscribe(`cueprompt/${code}/state`);
      send('hello');
      $('#remote-status').textContent = 'connected';
      $('#remote-pairing').classList.add('hidden');
      $('#remote-controls').classList.remove('hidden');
    });
    client.on('message', (_t, payload) => {
      let st; try { st = JSON.parse(payload.toString()); } catch { return; }
      $('#remote-title').textContent = st.title || 'No script loaded';
      $('#remote-wpm').textContent = `${st.wpm} wpm · ${st.playing ? 'playing' : 'paused'}`;
      $('#r-toggle').textContent = st.playing ? '❚❚ Pause' : '▶ Play';
    });
    client.on('close', () => { $('#remote-status').textContent = 'reconnecting…'; });

    $('#r-toggle').onclick  = () => send('toggle');
    $('#r-slower').onclick  = () => send('speed', -5);
    $('#r-faster').onclick  = () => send('speed', 5);
    $('#r-prev').onclick    = () => send('prev');
    $('#r-next').onclick    = () => send('next');
    $('#r-restart').onclick = () => send('restart');
  }

  $('#remote-connect').addEventListener('click', connect);
  codeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') connect(); });
  if (prefillCode) connect();
}

/* --------------------------------------------------------- 12. Settings wiring */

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

/* ------------------------------------------------------------------ 13. Init */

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
