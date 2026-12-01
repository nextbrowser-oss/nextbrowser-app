const fs = require('node:fs');
const path = require('node:path');
const read = (name) =>
  fs.readFileSync(path.join(__dirname, name), 'utf8').replace(/\r\n/g, '\n');
const manifest = JSON.parse(read('manifest.json'));
const html = read('index.html').replace('/* app */', () => read('app.js'));
fs.writeFileSync(
  path.join(__dirname, 'knowledge-notes.nbmini.json'),
  JSON.stringify({ ...manifest, html }) + '\n',
);
