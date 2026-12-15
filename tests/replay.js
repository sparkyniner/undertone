// Node: run the sweep receiver on a signal that a page could not read and handed to server.js (recordings/*.f32:
// the modem's band at 3000 samples per second, real and imaginary part in turn).
//   node tests/replay.js "$PWD" recordings/<file>
const dir = process.argv[2], file = process.argv[3]; global.RS = require(dir + '/rs.js');
const { Chirp, ChirpRx } = require(dir + '/chirp.js'), Air = require(dir + '/air.js');
const buf = require('fs').readFileSync(file), x = new Float32Array(buf.buffer, buf.byteOffset, buf.length >> 2), n = x.length >> 1;
const air = new Air(48000), rx = new ChirpRx(Chirp.FS, len => air.nsymFor(len), 0), at = () => (rx.n / Chirp.FS).toFixed(2).padStart(6) + ' s  ';
let pw = 0; for (const v of x) pw += v * v;
console.log(file.split('/').pop() + ': ' + (n / Chirp.FS).toFixed(1) + ' s, level ' + (10 * Math.log10(pw / n + 1e-30)).toFixed(0) + ' dB');
rx.onStart = m => console.log(at() + 'start ' + m);
rx.debug = d => console.log(at() + 'timing found ' + JSON.stringify(d));
rx.onFrame = (b, m, info) => console.log(at() + 'FRAME ' + m + ' ' + b.length + ' B, ' + info.snr.toFixed(0) + ' dB above noise, ' + info.fixed + '/' + info.cap + ' errors fixed');
rx.onLost = (m, len) => console.log(at() + 'lost ' + m + (len ? ' frame of ' + len + ' B' : ', header unreadable'));
for (let i = 0; i < n; i++) rx._put(x[2 * i], x[2 * i + 1]);
console.log(JSON.stringify(rx.stats));
