const fs = require('node:fs');
const { parsePackage } = require('../electron/mini-apps/store.cjs');
const { syncNamespace } = require('../electron/mini-apps/sync.cjs');
const [file, sourcePublication] = process.argv.slice(2);
if (!file)
  throw Error(
    'Usage: node scripts/mini-app-sync-space.cjs PACKAGE [PUBLICATION_ID]',
  );
const pkg = parsePackage(fs.readFileSync(file, 'utf8'));
if (pkg.apiVersion !== 3)
  throw Error('This package does not declare document sync.');
console.log(syncNamespace({ pkg, sourcePublication }));
