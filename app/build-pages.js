// Publish only the static browser app. No test harnesses, local server or recordings.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const files = require('./site-files.js');
const out = path.resolve(__dirname, '../_site');
const hash = crypto.createHash('sha256');

function write(name, data) {
  const target = path.join(out, name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, data);
  hash.update(name).update(data);
}

for (const name of [...files, 'site-files.js']) {
  let data = fs.readFileSync(path.join(__dirname, name));
  if (name.endsWith('.html')) {
    data = data.toString().replace('<html lang="en">', '<html lang="en" data-static>');
  }
  write(name, data);
}
write('preview.png', fs.readFileSync(path.join(__dirname, '../docs/preview.png')));
write('LICENSE.txt', fs.readFileSync(path.join(__dirname, '../LICENSE')));
write('THIRD_PARTY.txt', fs.readFileSync(path.join(__dirname, '../docs/THIRD_PARTY.md')));
// Ship the cache list in the versioned worker. An upgrading browser may
// still have the previous release's site-files.js in its HTTP cache.
const sw = fs.readFileSync(path.join(__dirname, 'sw.js'), 'utf8')
  .replace("importScripts('./site-files.js');", 'const SITE_FILES = ' + JSON.stringify(files) + ';');
const revision = hash.update(sw).digest('hex').slice(0, 16);
fs.writeFileSync(path.join(out, 'sw.js'), sw.replace(/const CACHE = PREFIX \+ '[^']+';/, "const CACHE = PREFIX + '" + revision + "';"));
console.log('Built Undertone for GitHub Pages', revision);
