// node tests/test-range-ring.js "$PWD" — real range controls and ringtone PCM, no devices.
const assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs');
const dir = process.argv[2] || process.cwd();
const read = name => fs.readFileSync(dir + '/' + name, 'utf8');
const html = read('range.html'), script = new vm.Script(read('range.js'));
const Air = require(dir + '/air.js'), JamWatch = require(dir + '/jam.js').JamWatch;
const Modem = new Function('Air', 'JamWatch', read('modem.js') + ';return Modem')(Air, JamWatch);
global.RS = require(dir + '/rs.js');
global.LongSync = require(dir + '/longsync.js');
const noop = () => {};
function page(locked) {
  const store = new Map([['rn.protocol', 'ULTRASOUND'], ['rn.reach', '4'], ['rn.ringtone', locked ? '1' : '0']]);
  const events = {}, sent = [], el = () => ({ classList: { add:noop, toggle:noop }, children:[], prepend:noop });
  const ui = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m => [m[1], el()]));
  ui.band.value = 'LOW'; ui.size.value = '12'; ui.keep.checked = ui.ten.checked = true;
  const ctx = vm.createContext({
    Modem, Air, crypto, Uint8Array, navigator:{}, performance, setInterval:noop, setTimeout:setImmediate,
    addEventListener:(name, fn) => events[name] = fn,
    localStorage:{getItem:k => store.get(k), setItem:(k,v) => store.set(k,v)},
    document:{getElementById:id => ui[id], createElement:el, body:el(), addEventListener:noop}
  });
  ctx.window = ctx; script.runInContext(ctx);
  const { modem, tr } = ctx.__range;
  modem.start = async () => { modem.started = true; modem.ctx = {sampleRate:48000}; };
  modem.send = async (...args) => sent.push(args);
  modem.snapshot = () => assert.fail('tried to record audible sound');
  return { ui, modem, tr, sent, lock(on) {
    store.set('rn.ringtone', on ? '1' : '0'); events.storage({key:'rn.ringtone'});
  }};
}
(async () => {
  assert.match(html, /option value="RING"/);
  assert.match(html, /option value="AUD"/);
  const {ui, modem, sent, lock} = page(true);
  assert.equal(modem.protocol, 'RING');
  assert.equal(ui.speed.value, 'RING'); assert(ui.speed.disabled && ui.band.disabled && ui.size.disabled);
  assert.equal(ui.band.value, 'AUD'); assert.equal(ui.size.value, '146');
  assert(!ui.batch.hidden && ui.keep.disabled);
  ui.speed.value = 'FOUR'; // stale form state must never bypass the lock
  await ui.send.onclick();
  for (let i = 0; i < 15; i++) await new Promise(setImmediate);
  assert.equal(sent.length, 10);
  for (const [i, [b, ...args]] of sent.entries()) {
    assert.deepEqual(args, ['RING', 'AUD', false, 1]);
    assert.equal(b.length, 146); assert.equal(b[13], 10); assert.equal(b[5], i);
  }
  for (const sampleRate of [44100, 48000]) {
    const rx = page(true);
    rx.modem.ctx = modem.ctx = {sampleRate};
    const pcm = modem._waveform(sent[0][0], 'RING', 'AUD');
    assert.equal(pcm.length / sampleRate, modem.airtime(146, 'RING'));
    const air = rx.modem._air('AUD');
    air.feed(new Float32Array(12000)); air.feed(pcm); air.feed(new Float32Array(24000));
    const v = rx.tr.view(Date.now()).live;
    assert.equal(v.mode, 'RING'); assert.equal(v.band, 'AUD'); assert.equal(v.got, 1);
    assert.match(require(dir + '/range.js').text([v]), /Ringtone +audible +146 B +1\/1 .* B\/s/);
  }
  lock(false); assert(!ui.speed.disabled);
  const other = page(false);
  assert.equal(other.ui.speed.value, 'FOUR'); assert.equal(other.ui.band.value, 'GG');
  other.modem.onLost('C32', 146, 'AUD');
  other.ui.speed.value = 'RING'; other.ui.speed.onchange();
  assert.equal(other.ui.band.value, 'AUD'); assert.equal(other.ui.send.textContent, 'Send 10 signals');
  other.ui.speed.value = 'CHIRP7'; other.ui.speed.onchange();
  assert.equal(other.ui.band.value, 'LOW'); assert.equal(other.ui.size.value, '50');
  await other.ui.send.onclick();
  let cancelled = false; other.modem.cancelSend = () => { cancelled = true; };
  other.lock(true);
  assert(cancelled && other.ui.speed.disabled && other.ui.speed.value === 'RING');
  console.log('Audible range test passed at 44.1 and 48 kHz, including lock and 10-signal batch');
})().catch(e => { console.error(e); process.exitCode = 1; });
