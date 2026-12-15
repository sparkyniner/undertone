// object-ui.js — the Objects tab: camera, lock, notes on objects. Vision and codec live in object.js.
// Shares the app's store (window.ROOM, app.js), so the sound exchange keeps running while the camera is used.
//
// Lock: once an object has been seen steadily it is LOCKED. The lock survives bad frames, the object leaving
// the picture and the phone being put down, so its notes stay on screen while you read and the target stays
// fixed while you write. It moves to another object only when that one is seen steadily and you are not in
// the middle of writing, or when you press Release.
// Pair: the object locked before the current one is kept as the first of a pair. Two-object notes are
// encrypted with a key rebuilt from how both objects look (object.js); the page tries to open every such note
// whenever a new pair is in front of it.
(() => {
  const $ = id => document.getElementById(id);
  const { hex, shortOf } = RN;
  const store = window.ROOM ? ROOM.store : new RN.Store();
  const id = window.ROOM ? ROOM.id : RN.loadIdentity();
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const say = (el, html) => { if ($(el).innerHTML !== html) $(el).innerHTML = html; };
  const video = $('video'), view = $('canvas'), vctx = view.getContext('2d');
  const work = document.createElement('canvas'), wctx = work.getContext('2d', { willReadFrequently: true });
  const tint = document.createElement('canvas'), tctx = tint.getContext('2d');
  const KEEP = 5, SAME = 0.80;                       // frames for "steady"; similarity that counts as the locked object
  let running = false, recent = [], lock = null, prev = null, other = false, notes = OBJ.collect(store);
  const opened = new Map();                          // note key → text of two-object notes opened in this visit
  let trying = false, triedSig = '';

  const who = short => esc(store.nameOf(short) || hex(short));
  const when = ts => new Date(ts * 1000).toLocaleDateString();
  const keyOf = n => hex(n.short) + ':' + n.seq;
  const writing = () => $('text').value.trim() !== '' || document.activeElement === $('text');

  function loop() { if (!running) return; try { if (!window.ROOM || ROOM.tab === 'objects') step(); } catch (e) { say('status', 'error: ' + esc(e.message)); } setTimeout(loop, 220); }
  function step() {
    if (!video.videoWidth) return;
    const k = 480 / Math.max(video.videoWidth, video.videoHeight);
    work.width = Math.round(video.videoWidth * k); work.height = Math.round(video.videoHeight * k);
    wctx.drawImage(video, 0, 0, work.width, work.height);
    analyse(wctx.getImageData(0, 0, work.width, work.height));
  }

  // one frame: cut out the object, show it, update the lock
  function analyse(img) {
    const r = OBJ.read(img);
    if (view.width !== img.width || view.height !== img.height) { view.width = img.width; view.height = img.height; }
    vctx.putImageData(img, 0, 0);
    other = false;
    if (!r.ok) { recent = []; if (lock) lock.inView = false; say('seen', esc(r.reason)); render(); return r; }
    recent.push(r.fp); if (recent.length > KEEP) recent.shift();
    const mid = OBJ.medoid(recent), steady = recent.length === KEEP && recent.every(f => OBJ.similarity(f, mid) > 0.88);
    const isLocked = lock && OBJ.similarity(r.fp, lock.fp) >= SAME;
    if (lock) lock.inView = isLocked;
    if (isLocked) { lock.seen = Date.now(); if (steady && lock.views.length < 6 && lock.views.every(f => OBJ.similarity(f, mid) < 0.97)) lock.views.push(mid); if (lock.kvs.length < 4 && steady) lock.kvs.push(r.kv); }
    else if (steady) {
      if (lock && writing()) other = true;            // do not swap the target under a half-written note
      else { if (lock) prev = lock; lock = { fp: mid, views: [mid], kvs: [r.kv], inView: true, seen: Date.now(), thumb: snapshot(img, r.seg) }; }
    }
    drawCutout(r.seg, isLocked || (lock && lock.fp === mid));
    say('seen', lock && lock.inView ? 'Object found · <span class="ok">locked</span>' : 'Object found · ' + (steady ? 'steady' : 'hold still…'));
    render();
    return r;
  }

  // small picture of the locked object, so it stays clear what a note will be attached to
  function snapshot(img, seg) {
    const b = seg.bbox, s = seg.scale, x = Math.max(0, b.x0 * s - 6), y = Math.max(0, b.y0 * s - 6);
    const w = Math.min(img.width - x, (b.x1 - b.x0 + 1) * s + 12), h = Math.min(img.height - y, (b.y1 - b.y0 + 1) * s + 12);
    const full = document.createElement('canvas'); full.width = img.width; full.height = img.height; full.getContext('2d').putImageData(img, 0, 0);
    const c = document.createElement('canvas'); c.height = 96; c.width = Math.max(24, Math.round(96 * w / h));
    c.getContext('2d').drawImage(full, x, y, w, h, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.7);
  }

  // darken everything that is not the object and outline its box (green = the locked object)
  function drawCutout(seg, locked) {
    const { W, H, mask, bbox } = seg; tint.width = W; tint.height = H;
    const im = tctx.createImageData(W, H);
    for (let i = 0; i < W * H; i++) im.data[i * 4 + 3] = mask[i] ? 0 : 150;
    tctx.putImageData(im, 0, 0);
    vctx.imageSmoothingEnabled = true; vctx.drawImage(tint, 0, 0, W * seg.scale, H * seg.scale);
    vctx.strokeStyle = locked ? '#3fb950' : '#58a6ff'; vctx.lineWidth = locked ? 4 : 2;
    vctx.strokeRect(bbox.x0 * seg.scale, bbox.y0 * seg.scale, (bbox.x1 - bbox.x0 + 1) * seg.scale, (bbox.y1 - bbox.y0 + 1) * seg.scale);
  }

  // best similarity between a note and any view of the locked object
  const simTo = n => Math.max(...lock.views.map(v => Math.max(...n.fps.map(f => OBJ.similarity(v, f)))));
  const meta = n => '<div class="dim">' + who(n.short) + ' · ' + when(n.ts) + (n.pair ? ' · two objects' : ' · ' + n.fps.length + ' view' + (n.fps.length > 1 ? 's' : '')) + '</div>';

  // try every two-object note on this device against the pair in front of the camera (previous + current lock)
  async function tryPairs() {
    if (trying || !lock || !prev) return;
    const pend = notes.filter(n => n.pair && !opened.has(keyOf(n)));
    const sig = JSON.stringify([hex(prev.fp), prev.kvs.length, hex(lock.fp), lock.kvs.length, pend.map(keyOf)]);
    if (!pend.length || sig === triedSig) return;
    trying = true; triedSig = sig; render();
    try { for (const n of pend) { const t = await OBJ.openPair(n, prev.kvs, lock.kvs); if (t !== null) opened.set(keyOf(n), t); } }
    catch (e) { say('attached', '<span class="warn">Could not try the notes: ' + esc(e.message) + '</span>'); }
    finally { trying = false; render(); }
  }

  let lastLists = '';
  function render() {
    $('attach').disabled = !lock || ($('two').checked && !prev);
    $('text').placeholder = !lock ? 'Lock an object first…' : $('two').checked && !prev ? 'Now show the second object…' : 'Write a note…';
    $('lockbox').style.display = lock ? 'flex' : 'none';
    if (lock) {
      if ($('thumb').src !== lock.thumb) $('thumb').src = lock.thumb;
      $('thumb0').style.display = prev ? '' : 'none'; if (prev && $('thumb0').src !== prev.thumb) $('thumb0').src = prev.thumb;
      $('plus').style.display = prev ? '' : 'none';
      say('lockstate', (prev ? '<b class="ok">Pair: first + second object</b>' : '<b class="ok">One object locked</b> <span class="dim">· show a second one to make a pair</span>') +
        (lock.inView ? '' : ' <span class="dim">· not in view; you can put the phone down to read or write</span>') +
        (other ? '<div class="warn">Another object is in view. Finish or clear your note, or press Release, to switch to it.</div>' : ''));
      say('fp', 'fingerprint ' + hex(lock.fp));
    }
    tryPairs();
    const open = lock ? OBJ.rank(lock.fp, notes).map(x => ({ note: x.note, sim: Math.max(x.sim, ...lock.views.map(v => Math.max(...x.note.fps.map(f => OBJ.similarity(v, f))))) }))
      .sort((a, b) => b.sim - a.sim).filter(x => x.sim >= OBJ.MAYBE).slice(0, 5) : [];
    const pairs = notes.filter(n => n.pair && opened.has(keyOf(n)));
    const sig = JSON.stringify([!!lock, lock && hex(lock.fp), lock && lock.views.length, !!prev, running, trying, open.map(x => [keyOf(x.note), Math.round(x.sim * 100)]), notes.map(n => keyOf(n) + n.fps.length), [...opened.keys()]]);
    if (sig === lastLists) return; lastLists = sig;
    const rows = pairs.map(n => '<div class="note"><div class="text"><b class="ok">🔓</b> ' + esc(opened.get(keyOf(n))) + meta(n) + '</div></div>').concat(open.map(x => {
      const sure = x.sim >= OBJ.MATCH;
      return '<div class="note"><div class="bar"><i style="width:' + Math.round(x.sim * 100) + '%"></i></div><div class="text">' +
        (sure ? '<b class="ok">✓</b> ' : '<span class="warn">possibly</span> ') + esc(x.note.text) + meta(x.note).replace('</div>', ' · open note · ' + Math.round(x.sim * 100) + '%</div>') + '</div>' +
        (sure ? '' : '<button class="sec" data-confirm="' + keyOf(x.note) + '">this is it</button>') + '</div>';
    }));
    const nPair = notes.filter(n => n.pair).length;
    if (!lock) $('matches').innerHTML = running ? 'Waiting for a steady object.' : '—';
    else $('matches').innerHTML = (rows.length ? rows.join('') : 'Nothing opens for ' + (prev ? 'this pair' : 'this object') + '.') +
      (trying ? '<div class="dim">Trying the two-object notes on this device…</div>' : '');
    const openNotes = notes.filter(n => !n.pair);
    $('all').innerHTML = (nPair ? '<div class="note"><div class="text">🔒 ' + nPair + ' two-object note' + (nPair > 1 ? 's' : '') + ', ' + pairs.length + ' opened. Nothing about their objects is readable: show the right two objects to open one.</div></div>' : '') +
      (openNotes.length ? openNotes.slice().sort((a, b) => b.ts - a.ts).map(n =>
        '<div class="note"><div class="text">' + esc(n.text) + meta(n) + '</div>' +
        '<button class="sec" data-confirm="' + keyOf(n) + '"' + (lock ? '' : ' disabled') + '>this is it</button></div>').join('') : '') || 'None yet.';
  }

  async function attach() {
    const text = $('text').value.trim(), two = $('two').checked; if (!text || !lock || (two && !prev)) return;
    const max = two ? OBJ.MAX_PAIR_TEXT : OBJ.MAX_TEXT;
    if (new TextEncoder().encode(text).length > max) { say('attached', '<span class="warn">Too long: at most ' + max + ' bytes.</span>'); return; }
    $('attach').disabled = true; say('attached', two ? 'Encrypting…' : '');
    try {
      const body = two ? await OBJ.pairBody(prev.kvs, lock.kvs, text) : OBJ.noteBody(lock.fp, text);
      const e = store.append(id, OBJ.T_NOTE, body);
      if (two) opened.set(hex(shortOf(id.pub)) + ':' + e.seq, text);
      $('text').value = '';
      say('attached', '<span class="ok">✓ Note left' + (two ? ', encrypted: it opens only in front of these two things' : ', open to everyone who carries it') +
        '.</span> It is passed on whenever Undertone is on near another phone.');
    } catch (e) { say('attached', '<span class="warn">Could not attach: ' + esc(e.message) + '</span>'); }
    refresh();
  }
  // "this is it": store the locked object's fingerprint as one more view of that open note's object
  function confirmNote(key) {
    const n = notes.find(x => keyOf(x) === key); if (!n || n.pair || !lock) return;
    if (Math.max(...lock.views.map(v => Math.max(...n.fps.map(f => OBJ.similarity(v, f))))) > 0.93) { say('attached', 'This view is already known for that note.'); return; }
    store.append(id, OBJ.T_VIEW, OBJ.viewBody(lock.fp, n.short, n.seq));
    say('attached', '<span class="ok">✓ Added this view to that note.</span>'); refresh();
  }
  function refresh() { notes = OBJ.collect(store); say('ostatus', notes.length + ' object note' + (notes.length === 1 ? '' : 's') + ' on this device'); render(); }

  if (window.ROOM) ROOM.listeners.push(refresh); else store.onChange = refresh;
  document.addEventListener('click', ev => { const d = ev.target.dataset || {}; if (d.confirm) confirmNote(d.confirm); });
  $('two').onchange = $('one').onchange = () => { lastLists = ''; render(); };
  $('attach').onclick = attach;
  $('text').addEventListener('keydown', e => { if (e.key === 'Enter') attach(); });
  $('release').onclick = () => { lock = null; prev = null; recent = []; say('attached', ''); render(); };
  $('cam').onclick = async () => {
    try {
      $('cam').disabled = true;
      const stream = await (window.ROOM && ROOM.camera ? ROOM.camera() : navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false }));
      video.srcObject = stream; await video.play();
      $('cam').textContent = 'Camera on'; running = true; loop();
    } catch (e) { say('seen', 'Could not start the camera: ' + esc(e.message)); $('cam').disabled = false; }
  };
  refresh();

  // lets a test feed still pictures instead of the camera: KEEP pictures of the same object give a lock
  window.__objectTest = img => { const r = analyse(img); return { ok: r.ok, reason: r.reason, fp: r.ok ? hex(r.fp) : null, locked: lock ? hex(lock.fp) : null, first: prev ? hex(prev.fp) : null, inView: !!(lock && lock.inView), other, trying, opened: [...opened.values()] }; };
  window.__objectAttach = text => { $('text').value = text; return attach(); };
})();
