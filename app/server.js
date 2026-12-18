// Serves the app over HTTPS on the local network (the phone needs HTTPS for microphone access)
// and over plain HTTP on localhost. Run: node server.js
const fs = require('fs'), path = require('path'), http = require('http'), https = require('https'), os = require('os');
const root = __dirname;
const PORT = +process.argv[2] || 8080, TLS_PORT = +process.argv[3] || 8443;   // node server.js [http port] [https port]
const types = { '.css': 'text/css', '.html': 'text/html', '.js': 'application/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.md': 'text/plain',
  '.svg': 'image/svg+xml', '.png': 'image/png' };

// A page may hand over a signal it could not read (the modem's band only, see app.js): kept in recordings/ for checking.
function record(req, res) {
  const q = new URL(req.url, 'http://x').searchParams, tag = ['dev', 'band', 'mode', 'why', 'fs'].map(k => String(q.get(k) || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 12)).join('-');
  const chunks = []; let size = 0;
  req.on('data', c => { size += c.length; if (size > 4e6) req.destroy(); else chunks.push(c); });
  req.on('end', () => { const dir = path.join(root, 'recordings'); fs.mkdirSync(dir, { recursive: true });
    const old = fs.readdirSync(dir).sort(); while (old.length >= 60) fs.unlinkSync(path.join(dir, old.shift()));     // keep the newest 60
    fs.writeFileSync(path.join(dir, new Date().toISOString().replace(/[:.]/g, '-') + '-' + tag + '.f32'), Buffer.concat(chunks)); res.writeHead(200); res.end('ok'); });
}

function handler(req, res) {
  if (req.method === 'POST' && req.url.split('?')[0] === '/rec') return record(req, res);
  // Only serve the browser app. Local certificates, diagnostic audio
  // and development files must stay off the static download path.
  const missing = () => { res.writeHead(404); res.end('not found'); };
  let p;
  try { p = decodeURIComponent(req.url.split('?')[0]); } catch { return missing(); }
  if (p === '/') p = '/index.html';
  const logo = /^\/relay(?:-wordmark)?\.svg$|^\/relay-(?:32|180|192|512)\.png$/.test(p);
  if ((!logo && !/^\/(?:lib\/)?[a-zA-Z0-9][a-zA-Z0-9._-]*\.(?:js|html|json|wasm|css)$/.test(p)) || p==='/server.js')
    return missing();
  const file = path.join(root,p);
  try {
    if (fs.realpathSync(file)!==file || !fs.statSync(file).isFile()) return missing();
  } catch { return missing(); }
  res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}

const lan = Object.values(os.networkInterfaces()).flat().find(i => i.family === 'IPv4' && !i.internal)?.address || 'localhost';
http.createServer(handler).listen(PORT, () => console.log('http  → http://localhost:' + PORT + '  (laptop)'));
const cert = path.join(root, 'cert'), key = path.join(cert, 'key.pem'), crt = path.join(cert, 'cert.pem');
if (fs.existsSync(key) && fs.existsSync(crt)) {
  https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(crt) }, handler)
    .listen(TLS_PORT, '0.0.0.0', () => console.log('https → https://' + lan + ':' + TLS_PORT + '  (phone, same Wi-Fi; accept the self-signed certificate warning)'));
} else console.log('no cert/ folder: HTTPS disabled. Run make-cert.sh first.');
