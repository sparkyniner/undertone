// stroke-ui.js — the Codes tab. Make a pen code and copy it by hand; point the camera at the drawing to check it
// group by group; read codes other people drew. Codes are read on this phone: nothing is sent anywhere.
// The code itself and the reader are in stroke.js.
(() => {
  const S = STROKE, $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const say = (el, html) => { if ($(el).innerHTML !== html) $(el).innerHTML = html; };
  const hex = a => Array.from(a, b => b.toString(16).padStart(2, '0')).join('');
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  const PAPER = '#f3efe4', INK = '#15181c', DIM = '#8d9096', COL = { good: '#1a7f37', bad: '#d1242f', maybe: '#bc4c00' };
  const nums = (st, k) => st.map((s, i) => s === k ? i + 1 : 0).filter(Boolean);
  const listOf = a => a.length === 1 ? 'group ' + a[0] : 'groups ' + a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
  const cap = t => t.charAt(0).toUpperCase() + t.slice(1);

  // ---------- make ----------
  let size = 5, data = null, cw = null, isText = true, status = null;     // status: per group, from the last check
  function setCode(d, text) { data = d; cw = S.encode(d); isText = text; status = null; drawGuide();
    const n = 3 + 4 * cw.length;
    $('cdesc').textContent = n + ' strokes: 2 to start, ' + cw.length + ' groups of 4 (' + data.length + ' for the ' + (text ? 'text' : 'ID') + ', ' + (cw.length - data.length) + ' check groups), 1 to end.'; }
  function fromInput() {
    const t = $('ctext').value;
    if (!t.length) { $('cerr').textContent = 'Type up to ' + size + ' characters, or press Random ID.'; return; }
    if (/[^\x20-\x7e]/.test(t)) { $('cerr').textContent = 'Use plain letters, digits and punctuation: no accents or emoji.'; return; }
    $('cerr').textContent = ''; setCode(S.fromText(t, size), true);
  }
  function drawGuide() {
    if (!cw) return;
    const c = $('cguide'), w = c.parentElement.clientWidth || 340, dpr = window.devicePixelRatio || 1, L = S.guideLayout(cw.length, w), h = L.height + 8;
    c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); c.style.height = h + 'px'; c.dataset.w = w;
    const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.fillStyle = PAPER; g.fillRect(0, 0, w, h); g.translate(0, 4);
    const labels = Array.from(cw, (b, i) => i < data.length ? (isText ? (b === 32 ? '␣' : String.fromCharCode(b)) : b.toString(16).padStart(2, '0')) : 'chk');
    S.draw(g, cw, w, { ink: INK, dim: DIM, labels, colors: status && status.map(s => COL[s] || null) });
  }
  // the guide is drawn at the width it has; redraw when the tab is shown or the screen turns
  setInterval(() => { if ((!window.ROOM || ROOM.tab === 'codes') && $('cguide').parentElement.clientWidth && +$('cguide').dataset.w !== $('cguide').parentElement.clientWidth) drawGuide(); }, 400);

  // ---------- read ----------
  const video = $('cvideo'), can = $('ccanvas'), ctx = can.getContext('2d', { willReadFrequently: true });
  let running = false, checking = false, hits = [], lastShown = '', pauseUntil = 0;
  async function startCam() {
    if (running) return;
    try {
      $('ccam').disabled = true;
      const stream = await (window.ROOM && ROOM.camera ? ROOM.camera() : navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false }));
      video.srcObject = stream; await video.play();
      running = true; $('ccam').textContent = 'Camera on'; can.style.display = 'block'; loop();
    } catch (e) { say('cstatus', 'Could not start the camera: ' + esc(e.message)); $('ccam').disabled = false; }
  }
  function loop() {
    if (!running) return;
    let wait = 300;
    try { if ((!window.ROOM || ROOM.tab === 'codes') && Date.now() > pauseUntil && video.readyState >= 2 && video.videoWidth) { grab(); wait = 60; } }
    catch (e) { say('cstatus', 'error: ' + esc(e.message)); }
    setTimeout(loop, wait);
  }
  function grab() {
    const W = video.videoWidth, H = video.videoHeight;
    if (can.width !== W || can.height !== H) { can.width = W; can.height = H; }
    ctx.drawImage(video, 0, 0, W, H);
    return look(ctx.getImageData(0, 0, W, H));
  }
  // read one picture that is already on the canvas, draw what was found over it, and report
  function look(img) {
    const t0 = performance.now(), r = S.read(img); r.ms = Math.round(performance.now() - t0);
    paint(r, img.width); report(r); return r;
  }
  // per group: good (read and matches), bad (differs from the code being checked), maybe (unreadable or repaired)
  function groupStatus(r) {
    if (!r.raw) return null;
    if (checking && cw) return r.raw.length === cw.length ? r.raw.map((b, i) => b < 0 ? 'maybe' : b === cw[i] ? 'good' : 'bad') : null;
    if (r.ok) return r.raw.map((b, i) => r.fixed.includes(i) || r.erased.includes(i) ? 'maybe' : 'good');
    return r.raw.map(b => b < 0 ? 'maybe' : null);
  }
  function paint(r, W) {
    const lw = Math.max(2, W / 360), seg = (a, b, col, w, alpha) => { ctx.globalAlpha = alpha; ctx.strokeStyle = col; ctx.lineWidth = w; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); ctx.globalAlpha = 1; };
    if (r.line) seg(r.line[0], r.line[1], '#2f81f7', lw, 0.7);
    for (const m of r.marks || []) seg(m.top, m.bottom, '#2f81f7', lw * 0.8, 0.75);
    const st = groupStatus(r);
    (r.spans || []).forEach((sp, g) => { if (sp) seg(sp[0], sp[1], st && COL[st[g]] || '#8b949e', lw * 4.5, 0.55); });
  }
  function report(r) {
    const st = groupStatus(r);
    if (checking) {
      if (st && st.some(Boolean)) { status = st; drawGuide(); }
      let msg;
      if (r.ok && same(Array.from(r.data), Array.from(data))) {
        const bad = nums(st, 'bad'), weak = nums(st, 'maybe'), fix = bad.concat(weak).sort((a, b) => a - b);
        msg = !fix.length ? '<b style="color:var(--green)">Your drawing reads correctly ✓</b> You are done.' :
          'It reads ✓, but only because the check strokes repaired ' + listOf(fix) + (bad.length ? ' (red: drawn differently from the guide)' : '') + (weak.length ? (bad.length ? ', ' : ' ') + '(orange: unclear)' : '') + '. Redraw ' + (fix.length > 1 ? 'them' : 'it') + ' so the code survives a smudge.';
      } else if (r.ok) msg = 'This is a different code (' + esc(S.describe(r.data).text ?? S.describe(r.data).hex) + '). Is the right drawing in view?';
      else if (st) {
        const bad = nums(st, 'bad'), maybe = nums(st, 'maybe');
        msg = cap((bad.length ? listOf(bad) + ' differ' + (bad.length === 1 ? 's' : '') + ' from the guide (red): compare stroke by stroke. ' : '') +
              (maybe.length ? listOf(maybe) + ' could not be read (orange): check there are 4 strokes and a clear gap on each side.' : ''));
        if (!msg) msg = 'Hold steady…';
      } else msg = hint(r);
      say('cstatus', msg); return;
    }
    if (!r.ok) { say('cstatus', hint(r)); return; }
    const key = hex(r.data), now = Date.now();
    hits = hits.filter(h => now - h.t < 3000); hits.push({ key, t: now });
    if (hits.filter(h => h.key === key).length < 2) { say('cstatus', 'Found a code, confirming…'); return; }
    say('cstatus', 'Read ✓ <span class="dim">(' + r.ms + ' ms)</span>'); show(r);
  }
  function hint(r) {
    if (r.stage === 'ink' || r.stage === 'line') return 'Looking for a code… hold the drawing flat and let its line fill most of the picture.';
    if (r.stage === 'marks') return 'Found a line: ' + esc(r.reason) + '.';
    return 'Found a line of strokes, but it does not add up yet: hold steady, or a group may be drawn wrong.';
  }
  function show(r) {
    const d = S.describe(r.data), rep = r.fixed.length + r.erased.length;
    say('cresult', '<div class="coderes">' + esc(d.text ?? d.hex) + '</div><div class="dim small">' + (d.text != null ? 'text' : 'ID') + ' · ' + r.cw.length + ' groups' +
      (rep ? ' · ' + rep + ' group' + (rep > 1 ? 's' : '') + ' repaired by the check strokes' : '') + (r.reversed ? ' · read upside down' : '') + '</div>');
    const key = hex(r.data);
    if (key !== lastShown) { lastShown = key; remember(key); if (navigator.vibrate) navigator.vibrate(60); }
  }

  // ---------- history ----------
  const KEY = 'rn.codes';
  const ago = t => { const s = (Date.now() - t) / 1000; return s < 60 ? 'just now' : s < 3600 ? Math.round(s / 60) + ' min ago' : s < 86400 ? Math.round(s / 3600) + ' h ago' : new Date(t).toLocaleDateString(); };
  function remember(key) { const list = JSON.parse(localStorage.getItem(KEY) || '[]').filter(x => x.hex !== key); list.unshift({ hex: key, when: Date.now() }); localStorage.setItem(KEY, JSON.stringify(list.slice(0, 30))); renderHistory(); }
  function renderHistory() {
    const list = JSON.parse(localStorage.getItem(KEY) || '[]');
    if (!list.length) { say('chist', 'Codes you read appear here.'); return; }
    say('chist', list.map(x => { const b = Uint8Array.from(x.hex.match(/../g).map(h => parseInt(h, 16))), d = S.describe(b);
      return '<div class="note"><code class="text">' + esc(d.text ?? d.hex) + '</code><span class="dim small">' + ago(x.when) + '</span></div>'; }).join('') +
      '<div style="margin-top:6px"><button class="sec" id="cclear">Clear</button></div>');
  }

  // ---------- a drawing made here, for trying the reader without a pen or a camera ----------
  function demo(o = {}) {
    if (!cw) return null;
    const W = 1280, H = 720, g = S.geometry(cw, { rand: Math.random, level: o.level ?? 1 }, { mutate: o.mutate }), len = g.x1 - g.x0;
    const rot = o.rot ?? ((Math.random() - 0.5) * 0.5 + (Math.random() < 0.3 ? Math.PI : 0)), s = 0.85 * Math.min(W / (len * Math.abs(Math.cos(rot)) + 84 * Math.abs(Math.sin(rot))), H / (len * Math.abs(Math.sin(rot)) + 84 * Math.abs(Math.cos(rot))));
    can.width = W; can.height = H; can.style.display = 'block';
    ctx.fillStyle = '#d8d2c4'; ctx.fillRect(0, 0, W, H);
    ctx.save(); ctx.translate(W / 2, H / 2); ctx.rotate(rot); ctx.scale(s, s); ctx.translate(-(g.x0 + g.x1) / 2, 0);
    ctx.strokeStyle = '#1d2024'; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const ln of g.lines) { ctx.lineWidth = ln.w; ctx.beginPath(); ln.pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke(); }
    ctx.restore();
    pauseUntil = Date.now() + 5000; hits = [];
    const r = look(ctx.getImageData(0, 0, W, H));
    if (!checking && r.ok) { say('cstatus', 'Read ✓ <span class="dim">(' + r.ms + ' ms, a drawing made here)</span>'); show(r); }
    return r;
  }

  // ---------- wiring ----------
  $('ctext').addEventListener('input', fromInput);
  $('csize').onchange = () => { size = +$('csize').value; $('ctext').maxLength = size; if (isText) { $('ctext').value = $('ctext').value.slice(0, size); fromInput(); } else { $('crand').onclick(); } };
  $('crand').onclick = () => { $('ctext').value = ''; $('cerr').textContent = ''; setCode(crypto.getRandomValues(new Uint8Array(size)), false); $('ctext').placeholder = 'random ID ' + hex(data); };
  $('ccam').onclick = startCam;
  $('ccheck').onclick = () => {
    if (!cw) return;
    checking = true; status = null; drawGuide();
    $('cchk').style.display = ''; $('cchk').textContent = 'Checking: ' + (isText ? S.describe(data).text : hex(data)); $('cstop').style.display = '';
    say('cresult', ''); say('cstatus', 'Point the camera at your drawing.'); startCam();
    $('cscan').scrollIntoView({ behavior: 'smooth' });
  };
  $('cstop').onclick = () => { checking = false; status = null; drawGuide(); $('cchk').style.display = 'none'; $('cstop').style.display = 'none'; say('cstatus', 'Reading any code.'); };
  $('cdemo').onclick = () => demo();
  document.addEventListener('click', ev => { if (ev.target.id === 'cclear') { localStorage.removeItem(KEY); lastShown = ''; renderHistory(); } });
  fromInput(); renderHistory();

  // test hooks: read a still picture as if it came from the camera; or a drawing made here
  window.__strokeTest = img => { can.width = img.width; can.height = img.height; can.style.display = 'block'; ctx.putImageData(img, 0, 0); pauseUntil = Date.now() + 5000; const r = look(img); return { ok: r.ok, reason: r.reason, data: r.data && hex(r.data), raw: r.raw, ms: r.ms }; };
  window.__strokeDemo = o => { const r = demo(o); return r && { ok: r.ok, reason: r.reason, data: r.data && hex(r.data), text: r.ok ? S.describe(r.data).text : null, raw: r.raw, fixed: r.fixed, erased: r.erased, ms: r.ms }; };
  window.__strokeCheck = (on = true) => { if (on) $('ccheck').onclick(); else $('cstop').onclick(); };
})();
