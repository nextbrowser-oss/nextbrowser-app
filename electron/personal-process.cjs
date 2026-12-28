const fs = require('node:fs/promises');
const path = require('node:path');

// Each personal profile runs in Processes as a ClawBrowser profile of its own, without a proxy.
// These are the nextctl paths for one: nextctl names the session folder with session.SanitizeName,
// and ClawBrowser keeps the Chromium profile in browser-config/Browser/id_<hex(slug)>/Default.

const exists = file => fs.lstat(file).then(() => true, () => false);

function processSlug(raw) {
  const slug = String(raw).replace(/[^A-Za-z0-9._-]+/g,'-').replace(/^-+|-+$/g,'');
  return slug || 'default';
}

function processDataDir(runtimeRoot,name) {
  const slug = processSlug(name);
  return path.join(runtimeRoot,'sessions',slug,'browser-config','Browser','id_' + Buffer.from(slug).toString('hex'));
}

function processProfileExists(runtimeRoot,name) {
  return exists(path.join(runtimeRoot,'profiles','profiles',processSlug(name) + '.json'));
}

// An ASCII name, close to the personal profile's, that no nextctl profile or session folder uses yet.
async function freeProcessName(runtimeRoot,name) {
  const base = processSlug(name.normalize('NFKD').replace(/[\u0300-\u036f]/g,'')).slice(0,48).replace(/-+$/,'');
  const stem = base === 'default' || base.length < 3 ? 'Personal' : base;
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? stem : stem + '-' + n;
    if (!await processProfileExists(runtimeRoot,candidate) && !await exists(path.join(runtimeRoot,'sessions',candidate))) return candidate;
  }
}

module.exports = { exists, processSlug, processDataDir, processProfileExists, freeProcessName };
