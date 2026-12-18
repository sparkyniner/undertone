// node tests/test-mic-start.cjs (requires playwright-core and Chrome)
// Disposable loopback origin. All input is synthetic and never routed to speakers.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const {chromium, devices} = require('playwright-core');

const root = path.join(__dirname, '..');
const files = new Set(require('../site-files.js'));
const server = http.createServer((req, res) => {
  const file = new URL(req.url, 'http://127.0.0.1').pathname.slice(1) || 'index.html';
  if (!files.has(file)) { res.writeHead(404); res.end(); return; }
  const types = {'.css':'text/css', '.js':'application/javascript', '.html':'text/html', '.json':'application/json'};
  res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
  res.end(fs.readFileSync(path.join(root, file)));
});

async function run(browser, url) {
  // Chrome with an Android viewport and user agent, not a physical Pixel.
  const ctx = await browser.newContext({...devices['Pixel 5'], serviceWorkers:'block'});
  await ctx.route('**/*', route => route.request().url().startsWith(url) ? route.continue() : route.abort());
  ctx.setDefaultTimeout(10000);
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', err => errors.push(String(err)));
  await page.goto(url);
  await page.waitForFunction(() => window.ROOM?._test?.modem);
  await page.evaluate(() => {
    const m = ROOM._test.modem;
    m.send = async () => {}; // No outbound beacon, even during the receive check.
    Modem.START_TIMEOUT_MS = 500;
    window.testMic = {calls:0, mode:'pending', contexts:[], streams:[]};
    const mic = window.testMic;
    window.AudioContext = class extends AudioContext {
      constructor() { super({sampleRate:48000}); mic.contexts.push(this); }
      resume() { return mic.mode === 'suspended' ? new Promise(() => {}) : super.resume(); }
    };
    window.AudioWorkletNode = class extends AudioWorkletNode {
      constructor(...args) {
        super(...args);
        if (mic.mode === 'stalled') this.port.close(); // No blocks despite a successful addModule.
      }
    };
    navigator.mediaDevices.getUserMedia = async () => {
      mic.calls++;
      if (mic.mode === 'pending') return new Promise(resolve => { mic.allowLate = resolve; });
      if (mic.mode === 'denied') throw new DOMException('Permission denied', 'NotAllowedError');
      const c = mic.contexts.at(-1);
      mic.input = c.createMediaStreamDestination();
      mic.streams.push(mic.input.stream);
      return mic.input.stream;
    };
  });
  const start = page.locator('#start'), problem = page.locator('#micProblem');
  const retryable = () => page.waitForFunction(() =>
    !document.querySelector('#start').disabled && !ROOM.started() &&
    testMic.contexts.every(c => c.state === 'closed'));

  // Leave the permission dialog unresolved. The UI must not report success,
  // issue a second permission request, or require a reload to retry.
  await start.click();
  await page.waitForFunction(() => !!testMic.allowLate);
  await page.evaluate(() => { ROOM.start(); });
  await retryable();
  assert.equal(await page.evaluate(() => testMic.calls), 1);
  assert(await problem.isVisible());
  assert.match(await problem.innerText(), /timed out/i);
  await page.evaluate(() => { testMic.mode = 'denied'; });
  await start.click();
  await page.waitForFunction(() => testMic.calls === 2);
  await retryable();
  assert(await problem.isVisible());
  assert.match(await problem.innerText(), /blocked.*Android.*Permissions/i);
  assert.equal(await page.evaluate(() => !!ROOM._test.modem.worker), false);

  // Add contact can also start the mic, without pressing Turn on first.
  const pair = await page.evaluate(async () => {
    await ROOM.pair.start();
    return { active: ROOM.pair.on, error: ROOM.pair.error };
  });
  assert.equal(pair.active, false);
  assert.match(pair.error, /blocked.*Android.*Permissions/i);
  await retryable();

  // An AudioContext that never resumes must still request access on tap
  // and release the granted input when startup times out.
  await page.evaluate(() => { testMic.mode = 'suspended'; });
  await start.click();
  await page.waitForFunction(() => testMic.calls === 4);
  await retryable();
  assert.equal(await page.evaluate(() => testMic.input.stream.getAudioTracks()[0].readyState), 'ended');

  // Grant a retry, then resolve the first request out of order. Its track
  // must be discarded without touching the new capture session.
  await page.evaluate(() => { Modem.START_TIMEOUT_MS = 6000; testMic.mode = 'allow'; });
  await start.click();
  await page.waitForFunction(() => ROOM.started());
  assert(await problem.isHidden());
  assert.equal(await page.evaluate(() => ROOM._test.modem.worker instanceof Worker), true);
  assert(page.workers().some(w => w.url().endsWith('/decoder-worker.js')));
  await page.evaluate(() => {
    testMic.stale = testMic.input.stream.clone();
    testMic.allowLate(testMic.stale);
  });
  await page.waitForFunction(() => testMic.stale.getAudioTracks()[0].readyState === 'ended');
  assert.equal(await page.evaluate(() => testMic.input.stream.getAudioTracks()[0].readyState), 'live');

  // Encode a real checked beacon. Exercise Web Audio capture, the receive
  // worker, frame validation and the UI, without a real microphone.
  await page.evaluate(() => {
    const m = ROOM._test.modem, c = m.ctx;
    const frame = RN.wire.checked(RN.wire.beacon(Uint8Array.of(1,2,3,4), []));
    const pcm = m._waveform(frame, 'ULTRASOUND', 'LOW');
    const src = c.createBufferSource();
    src.buffer = c.createBuffer(1, pcm.length, c.sampleRate);
    src.buffer.copyToChannel(pcm, 0);
    src.connect(testMic.input);
    src.start(c.currentTime + 0.25);
    testMic.ticks = 0;
    testMic.timer = setInterval(() => testMic.ticks++, 50);
  });
  await page.waitForFunction(() => /RX BEACON from 01020304.*CRC ok/.test(document.querySelector('#log').textContent));
  assert(await page.evaluate(() => { clearInterval(testMic.timer); return testMic.ticks > 10; }),
    'page timers stalled during reception');
  // A close during playback can leave a source with no "ended" callback.
  // Make sure that does not permanently mute the next capture session.
  await page.evaluate(() => {
    const m = ROOM._test.modem;
    m.ctx.createBufferSource = () => ({ connect() {}, start() {}, stop() {} });
    testMic.playback = Modem.prototype.send.call(m, Uint8Array.of(1, 2), 'ULTRASOUND')
      .then(() => 'played', err => err.name);
  });
  const disconnect = async () => {
    await page.evaluate(() => testMic.input.stream.getAudioTracks()[0].dispatchEvent(new Event('ended')));
    await retryable();
    assert(await problem.isVisible());
    assert(await page.evaluate(() => !ROOM._test.modem.worker &&
      testMic.streams.every(s => s.getTracks().every(t => t.readyState === 'ended'))));
  };
  await disconnect();
  assert.equal(await page.evaluate(() => testMic.playback), 'AbortError');
  assert(await page.evaluate(() => !ROOM._test.modem.txBusy));

  await page.evaluate(() => { testMic.mode = 'stalled'; });
  await start.click();
  await page.waitForFunction(() => ROOM._test.modem.capture === 'worklet');
  assert.equal(await page.evaluate(() => ROOM.started()), false, 'no first block yet');
  await page.waitForFunction(() => ROOM.started());
  assert.equal(await page.evaluate(() => ROOM._test.modem.capture), 'script');
  await disconnect();

  // A decoder that stops after startup must release the active mic too.
  await page.evaluate(() => { testMic.mode = 'allow'; });
  await start.click();
  await page.waitForFunction(() => ROOM.started());
  await page.evaluate(() => ROOM._test.modem.worker.dispatchEvent(new ErrorEvent('error', {cancelable:true})));
  await retryable();
  assert(await problem.isVisible());
  assert.equal(await page.evaluate(() => testMic.input.stream.getAudioTracks()[0].readyState), 'ended');

  // Some browsers allow capture but block dedicated workers.
  await page.evaluate(() => {
    testMic.mode = 'allow';
    window.Worker = class { constructor() { throw new DOMException('Worker blocked', 'SecurityError'); } };
  });
  await start.click();
  await page.waitForFunction(() => ROOM.started());
  assert(await page.evaluate(() => !ROOM._test.modem.worker && ROOM._test.modem.capture === 'worklet'));
  await disconnect();
  assert.deepEqual(errors, []);
  await ctx.close();
  console.log('Mic startup passed: pending, denied, suspended, retry, worker beacon, fallbacks and cleanup');
}

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({channel:'chrome', headless:true,
    args:['--mute-audio','--use-fake-device-for-media-stream','--disable-background-networking']});
  try { await run(browser, 'http://127.0.0.1:' + server.address().port + '/'); }
  finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => server.close());
