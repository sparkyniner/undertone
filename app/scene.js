// scene.js — live grid scanner. Finds a plain rectangle (paper, tile, tray…), reads which of its
// 4×6 cells have anything in them, decodes the pointer, and guides the user to write a new one.
(() => {
  const $ = id => document.getElementById(id);
  const { hex, eq, shortOf } = RN;
  const { ROWS, COLS } = GRID, NCELL = ROWS * COLS;
  const store = new RN.Store();
  const id = RN.loadIdentity(), myShort = shortOf(id.pub);
  let running = false, plan = null, history = [], lastKey = '', stableCount = 0, lastVoted = null;

  const video = $('video'), view = $('canvas'), vctx = view.getContext('2d');
  const work = document.createElement('canvas'), wctx = work.getContext('2d', { willReadFrequently: true });
  const say = (el, html) => { $(el).innerHTML = html; };
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const VOTE = 5;

  function loop() {
    if (!running) return;
    try { step(); } catch (e) { say('status', 'error: ' + esc(e.message)); }
    setTimeout(loop, 120);
  }

  function step() {
    if (!video.videoWidth) return;
    const scale = 640 / video.videoWidth;
    work.width = 640; work.height = Math.round(video.videoHeight * scale);
    wctx.drawImage(video, 0, 0, work.width, work.height);
    const img = wctx.getImageData(0, 0, work.width, work.height);
    view.width = work.width; view.height = work.height;
    vctx.drawImage(work, 0, 0);

    const found = GRID.findQuad(img);
    if (!found) {
      history = []; stableCount = 0; lastVoted = null;
      say('capacity', 'Looking for a plain rectangle: a sheet of paper, napkin, tile, tray or book cover, fully in view, on a surface of a different brightness.');
      say('cells', ''); return;
    }
    const rc = GRID.readCells(img, found.quad);
    history.push(rc.cells); if (history.length > VOTE) history.shift();
    const voted = new Uint8Array(NCELL);
    for (let i = 0; i < NCELL; i++) { let n = 0; for (const h of history) n += h[i]; voted[i] = n * 2 > history.length ? 1 : 0; }
    const key = voted.join('');
    stableCount = key === lastKey ? stableCount + 1 : 0; lastKey = key; lastVoted = voted;
    const stable = stableCount >= 3;

    // which rotation are we looking at? (a rectangle looks the same turned 180°)
    let rotated = false, shown = voted;
    if (plan) { const d0 = mism(voted, plan.target), d1 = mism(rev(voted), plan.target); rotated = d1 < d0; }
    else { const o = GRID.orient(voted); rotated = !!o && o !== voted && !same(o, voted); }
    shown = rotated ? rev(voted) : voted;

    drawGrid(rc.quad, shown, rotated);
    const count = voted.reduce((a, b) => a + b, 0);
    say('capacity', 'Rectangle found · ' + count + ' of ' + NCELL + ' cells occupied · ' + (stable ? '<span class="ok">stable</span>' : 'settling…'));
    say('cells', gridText(shown));
    if (!stable) return;

    if (plan) {
      const wrong = mism(shown, plan.target);
      if (wrong === 0) { say('guide', '<b class="ok">✓ This rectangle now stores your pointer. The next phone that looks at it will read it.</b>'); plan = null; }
      else say('guide', guideText(shown));
      return;
    }
    const r = GRID.readPointer(voted);
    if (r.ok) {
      const hits = [...store.chains.values()].filter(c => ARR.matchesPrefix(c.short, r.prefix, r.prefixBits));
      const verdict = !hits.length ? 'Unknown author: you hold nothing for this prefix yet. Keep the sound page listening nearby.'
        : hits.map(c => (store.nameOf(c.short) || hex(c.short)) + ': you hold up to #' + (c.entries.length - 1) + (c.entries.length - 1 >= r.seq ? ' (you have it)' : ' → this promises #' + r.seq + '; listen for it')).join('<br>');
      say('decoded', '<b class="ok">✓ A pointer is stored here</b><br>author prefix ' + r.prefix.toString(2).padStart(r.prefixBits, '0') + ', entry #' + r.seq + ' or later<br>' + verdict);
      localStorage.setItem('rn.scene', JSON.stringify({ prefix: r.prefix, prefixBits: r.prefixBits, seq: r.seq, when: Date.now() }));
    } else say('decoded', '<span class="dim">' + esc(r.reason) + '</span>');
  }

  const rev = c => Uint8Array.from(c).reverse();
  const same = (a, b) => a.every((v, i) => v === b[i]);
  const mism = (a, b) => { let n = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++; return n; };

  // draw the quad, grid lines and cell states. `shown` is in message orientation; `rotated` says
  // whether message cell i sits at image cell NCELL-1-i.
  function drawGrid(quad, shown, rotated) {
    const Hm = GRID.homography(quad), P = (u, v) => Hm(u, v);
    const cellPoly = (r, c) => [P(c / COLS, r / ROWS), P((c + 1) / COLS, r / ROWS), P((c + 1) / COLS, (r + 1) / ROWS), P(c / COLS, (r + 1) / ROWS)];
    for (let i = 0; i < NCELL; i++) {
      const j = rotated ? NCELL - 1 - i : i, r = (j / COLS) | 0, c = j % COLS, poly = cellPoly(r, c);
      const have = shown[i], want = plan ? plan.target[i] : null;
      let fill = null;
      if (plan) fill = have === want ? (want ? 'rgba(63,185,80,.45)' : null) : want ? 'rgba(240,136,62,.6)' : 'rgba(248,81,73,.6)';
      else if (have) fill = 'rgba(63,185,80,.4)';
      vctx.beginPath(); poly.forEach((p, k) => k ? vctx.lineTo(p.x, p.y) : vctx.moveTo(p.x, p.y)); vctx.closePath();
      if (fill) { vctx.fillStyle = fill; vctx.fill(); }
      vctx.strokeStyle = 'rgba(88,166,255,.9)'; vctx.lineWidth = 1.5; vctx.stroke();
      if (plan && have !== want) {
        const m = P((c + 0.5) / COLS, (r + 0.5) / ROWS);
        vctx.fillStyle = '#fff'; vctx.font = 'bold 20px system-ui'; vctx.textAlign = 'center'; vctx.textBaseline = 'middle';
        vctx.fillText(want ? '+' : '×', m.x, m.y);
      }
    }
    vctx.beginPath(); quad.forEach((p, k) => k ? vctx.lineTo(p.x, p.y) : vctx.moveTo(p.x, p.y)); vctx.closePath();
    vctx.strokeStyle = '#58a6ff'; vctx.lineWidth = 3; vctx.stroke();
  }

  function gridText(cells) {
    let h = '<div class="grid">';
    for (let i = 0; i < NCELL; i++) {
      const want = plan ? plan.target[i] : null, have = cells[i];
      const cls = plan ? (have === want ? (want ? 'on' : '') : want ? 'add' : 'del') : have ? 'on' : '';
      h += '<span class="cell ' + cls + '">' + (plan && have !== want ? (want ? '+' : '×') : '') + '</span>';
    }
    return h + '</div>';
  }
  function guideText(cells) {
    let add = 0, del = 0; for (let i = 0; i < NCELL; i++) if (cells[i] !== plan.target[i]) plan.target[i] ? add++ : del++;
    return 'Put any small object (coin, pebble, key, cap) on each <b style="color:#f0883e">orange +</b> cell' + (del ? ' and clear each <b style="color:#f85149">red ×</b> cell' : '') +
      '. ' + add + ' to add, ' + del + ' to remove. Use things that contrast with the surface.';
  }

  function leaveMark() {
    const which = $('which').value; let short, seq;
    if (which === 'me') { short = myShort; seq = store.head(myShort) - 1; }
    else { const c = store.chains.get(which); short = c.short; seq = c.entries.length - 1; }
    if (seq < 0) { say('guide', 'That chain has no entries yet: post something on the sound page first.'); return; }
    plan = GRID.planWrite(short, seq);
    say('guide', lastVoted ? guideText(lastVoted) : 'Point the camera at a plain rectangle.');
    say('decoded', '<span class="dim">writing: ' + hex(short) + ', entry #' + plan.enc.seq + '</span>');
  }

  function fillWhich() {
    const sel = $('which'), keep = sel.value; sel.innerHTML = '<option value="me">my own chain (' + hex(myShort) + ')</option>';
    for (const c of store.chains.values()) if (!eq(c.short, myShort) && c.entries.length)
      sel.innerHTML += '<option value="' + hex(c.short) + '">' + esc(store.nameOf(c.short) || hex(c.short)) + ' (#' + (c.entries.length - 1) + ')</option>';
    if (keep && [...sel.options].some(o => o.value === keep)) sel.value = keep;
  }

  $('cam').onclick = async () => {
    try {
      $('cam').disabled = true;
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false });
      video.srcObject = stream; await video.play();
      say('status', 'scanning'); $('mark').disabled = false; $('cam').textContent = 'Scanning…';
      running = true; loop();
    } catch (e) { say('status', 'could not start: ' + esc(e.message)); $('cam').disabled = false; }
  };
  $('mark').onclick = leaveMark;
  $('cancel').onclick = () => { plan = null; say('guide', 'Cancelled.'); };
  fillWhich();
  say('status', store.frontier().length + ' chains in local store');
  // the sound page in another tab keeps receiving: follow its store, and reload if the identity is reset there
  store.onChange = () => { fillWhich(); if (!running) say('status', store.frontier().length + ' chains in local store'); };
  window.addEventListener('storage', ev => { if (ev.key === 'rn.id' || ev.key === null) location.reload(); });

  // lets a test feed a still image instead of the camera
  window.__sceneTest = imgData => { const f = GRID.findQuad(imgData); if (!f) return null; const rc = GRID.readCells(imgData, f.quad); return { cells: Array.from(rc.cells).join(''), ptr: GRID.readPointer(rc.cells) }; };
})();
