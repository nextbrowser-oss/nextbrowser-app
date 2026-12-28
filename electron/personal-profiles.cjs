const { translate } = require("./interface-messages.cjs");
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { openBrowser, findBrowser, importPage, passwordsPage } = require('./personal-browser.cjs');
const { writeArchive, readArchive } = require('./personal-archive.cjs');
const firefox = require('./personal-firefox.cjs');
const safari = require('./personal-safari.cjs');
const { exists, processSlug, processDataDir, processProfileExists, freeProcessName } = require('./personal-process.cjs');
const { findSources, inspectSource, hasPortableData, categories, files } = require('./personal-sources.cjs');

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const changed = 'The source profile is being updated. Close that browser and try the import again.';

async function statFile(file) {
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile()) throw Error('A selected browser file is not a regular file.');
    return stat;
  } catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
}

// Read the current URL of each surviving tab. Chromium's session file may also
// contain page state and form data, which must stay in the original profile.
function tabUrls(bytes) {
  if (bytes.length < 8 || bytes.toString('ascii',0,4) !== 'SNSS' || ![1,3].includes(bytes.readInt32LE(4))) return [];
  const tabs = new Map(), closed = new Set();
  const tab = id => { if (!tabs.has(id)) tabs.set(id, { pages: new Map(), index: 0 }); return tabs.get(id); };
  for (let offset = 8; offset + 3 <= bytes.length;) {
    const size = bytes.readUInt16LE(offset);
    if (!size || offset + 2 + size > bytes.length) break;
    const cmd = bytes[offset + 2], data = bytes.subarray(offset + 3, offset + 2 + size);
    offset += 2 + size;
    if (data.length >= 8 && cmd === 0) tab(data.readInt32LE(4)).window = data.readInt32LE(0);
    if (data.length >= 8 && cmd === 2) tab(data.readInt32LE(0)).index = data.readInt32LE(4);
    if (data.length >= 8 && cmd === 7) tab(data.readInt32LE(0)).selected = data.readInt32LE(4);
    if (data.length >= 4 && cmd === 16) tabs.delete(data.readInt32LE(0));
    if (data.length >= 4 && cmd === 17) closed.add(data.readInt32LE(0));
    if (data.length >= 8 && (cmd === 5 || cmd === 11 || (cmd === 24 && data.length >= 12))) {
      const item = tab(data.readInt32LE(0)), index = data.readInt32LE(4);
      const start = cmd === 11 ? 0 : index;
      const count = cmd === 5 ? Infinity : cmd === 11 ? index : data.readInt32LE(8);
      if (start >= 0 && count > 0) {
        const newIndex = n => n < start ? n : n >= start + count ? n - count : Math.max(0,start - 1);
        item.pages = new Map([...item.pages].filter(([n]) => n < start || n >= start + count)
          .map(([n,address]) => [newIndex(n),address]));
        if (item.selected !== undefined) item.selected = newIndex(item.selected);
        if (item.last !== undefined) item.last = newIndex(item.last);
      }
    }
    if (cmd !== 6 || data.length < 16) continue;
    const length = data.readInt32LE(12);
    if (length < 0 || length > data.length - 16) continue;
    const item = tab(data.readInt32LE(4)), index = data.readInt32LE(8);
    let address;
    try {
      const url = new URL(data.toString('utf8',16,16 + length));
      if (['http:','https:'].includes(url.protocol) && !url.username && !url.password) address = url.href;
    } catch { /* Internal tabs are skipped. */ }
    item.pages.set(index,address);
    item.last = index;
  }
  return [...tabs.values()].filter(t => !closed.has(t.window)).sort((a,b) => (a.window ?? 0) - (b.window ?? 0) || a.index - b.index)
    .map(t => t.pages.get(t.selected ?? t.last)).filter(Boolean);
}

async function readTabs(source) {
  const dir = path.join(source,'Sessions');
  let files = [];
  try {
    if (!(await fs.lstat(dir)).isDirectory()) throw Error('Invalid browser sessions directory.');
    files = (await fs.readdir(dir)).filter(name => /^Session_\d+$/.test(name)).sort((a,b) => b.length - a.length || b.localeCompare(a)).map(name => path.join(dir,name));
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!files.length) files = ['Current Session','Last Session'].map(name => path.join(source,name));
  for (const file of files) {
    const stat = await statFile(file);
    if (!stat || stat.size < 8) continue;
    if (stat.size > 256 * 1024 * 1024) throw Error('Session file is too large to import.');
    const bytes = await fs.readFile(file);
    const after = await statFile(file);
    if (!after || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) throw Error(changed);
    if (bytes.toString('ascii',0,4) === 'SNSS') return tabUrls(bytes);
  }
  return [];
}

// Seed a new Chromium session with only the visible URLs. Startup-page prefs
// are protected on some browsers and would reopen old pages on every launch.
async function writeTabSession(dest, urls) {
  const parts = [Buffer.from('SNSS\x03\0\0\0','binary')];
  function ints(...values) {
    const bytes = Buffer.alloc(values.length * 4);
    values.forEach((n,i) => bytes.writeInt32LE(n,i * 4));
    return bytes;
  }
  function command(id, data) {
    const header = Buffer.alloc(3);
    header.writeUInt16LE(data.length + 1);
    header[2] = id;
    parts.push(header,data);
  }
  const windowId = 1;
  command(9,ints(windowId,0)); // Normal browser window.
  urls.forEach((url,i) => {
    const id = i + 2, address = Buffer.from(url), aligned = Math.ceil(address.length / 4) * 4;
    // A navigation pickle holds tab ID, history index, URL, title, page state and transition.
    const data = Buffer.alloc(16 + aligned + 12);
    data.writeUInt32LE(data.length - 4); data.writeInt32LE(id,4);
    data.writeInt32LE(address.length,12); address.copy(data,16);
    command(0,ints(windowId,id)); command(2,ints(id,i));
    command(6,data); command(7,ints(id,0));
  });
  command(8,ints(windowId,0)); command(255,Buffer.alloc(0));
  const sessions = path.join(dest,'Sessions');
  await fs.mkdir(sessions);
  const timestamp = (BigInt(Date.now()) + 11644473600000n) * 1000n;
  await fs.writeFile(path.join(sessions,'Session_' + timestamp),Buffer.concat(parts));
  await fs.writeFile(path.join(dest,'Preferences'),JSON.stringify({session:{restore_on_startup:1}}));
}

async function copyDatabase(source, dest, name) {
  const file = path.join(source,name);
  const before = await statFile(file);
  if (!before) return false;
  const busy = async () => (await Promise.all(['-wal','-journal'].map(s => statFile(file + s)))).some(stat => stat?.size);
  if (await busy()) throw Error(changed);
  const handle = await fs.open(file,'r');
  try {
    const header = Buffer.alloc(16);
    await handle.read(header,0,16,0);
    if (header.toString('ascii') !== 'SQLite format 3\0') throw Error('Invalid browser database: ' + name);
  } finally { await handle.close(); }
  await fs.copyFile(file, path.join(dest,name));
  const after = await statFile(file);
  if (!after || before.size !== after.size || before.mtimeMs !== after.mtimeMs || await busy()) throw Error(changed);
  return true;
}

async function snapshot(source, dest, selected) {
  if (!Array.isArray(selected) || !selected.length || selected.some(s => !categories.includes(s))) throw Error('Choose at least one supported data type.');
  if (!(await fs.lstat(source)).isDirectory()) throw Error('Select the original browser profile folder.');
  await fs.mkdir(dest, { recursive: true, mode: 0o700 });
  const imported = [];
  for (const kind of new Set(selected)) {
    if (kind === 'bookmarks') {
      const file = path.join(source,'Bookmarks');
      if (!await statFile(file)) continue;
      const raw = await fs.readFile(file,'utf8');
      if (!JSON.parse(raw).roots) throw Error('Invalid Chromium bookmarks.');
      await fs.writeFile(path.join(dest,'Bookmarks'), raw);
    } else if (kind === 'tabs') {
      const urls = await readTabs(source);
      if (!urls.length) continue;
      await writeTabSession(dest,urls);
    } else if (!await copyDatabase(source,dest,files[kind])) continue;
    imported.push(kind);
  }
  if (!imported.length) throw Error('No supported data found. Select a browser profile with the chosen data.');
  return imported;
}

// Counts what the new profile actually holds, so the person sees what was transferred.
async function countItems(dir,kinds) {
  const counts = {};
  for (const kind of kinds) {
    try {
      if (kind === 'bookmarks') {
        const queue = Object.values(JSON.parse(await fs.readFile(path.join(dir,'Bookmarks'),'utf8')).roots);
        let n = 0;
        while (queue.length) {
          const node = queue.pop();
          if (node?.type === 'url') n++;
          for (const child of node?.children || []) queue.push(child);
        }
        counts[kind] = n;
      } else if (kind === 'tabs') counts[kind] = (await readTabs(dir)).length;
      else {
        const { DatabaseSync } = require('node:sqlite');
        const db = new DatabaseSync(path.join(dir,files[kind]),{readOnly:true,allowExtension:false});
        try { counts[kind] = db.prepare('SELECT COUNT(*) AS n FROM ' + {history:'urls',favicons:'favicons',topSites:'top_sites',cookies:'cookies'}[kind]).get().n; }
        finally { db.close(); }
      }
    } catch { /* The count is informational; the import itself already succeeded. */ }
  }
  return counts;
}

function keyDirectory(root) {
  return path.join(path.dirname(root),'.recovery-keys',path.basename(root));
}
async function makeBackup(root, destination, profile, snapshotDir) {
  const archive = randomUUID() + '.nbarchive';
  const key = await writeArchive(path.join(destination,archive),keyDirectory(root),profile,snapshotDir);
  return {archive,key};
}
function describe(root, profile) {
  const backup = profile.backup;
  if (!backup) return profile;
  const validFile = (name,ext) => typeof name === 'string' && name.endsWith(ext) && uuid.test(name.slice(0,-ext.length));
  if (!validFile(backup.archive,'.nbarchive') || !validFile(backup.key,'.nbkey') || !uuid.test(profile.id)) {
    throw Error('Invalid local recovery file reference.');
  }
  return {...profile, backup: {archivePath:path.join(root,profile.id,backup.archive), keyPath:path.join(keyDirectory(root),backup.key)}};
}
// via: where the data came from when there is no scanned browser source ('bookmarks', 'archive').
async function importProfile(root, source, name, selected, active = () => true, origin, via) {
  name = profileName(name);
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  name = await availableName(root,name);
  const stage = await fs.mkdtemp(path.join(root,'.import-'));
  try {
    const id = randomUUID(), dest = path.join(stage,'browser','Default');
    const reader = {Firefox:firefox,Safari:safari}[origin?.browser];
    const imported = reader ? await reader.snapshot(source,dest,selected,writeTabSession) : await snapshot(source,dest,selected);
    const counts = await countItems(dest,imported);
    const profile = {id,name,kind:'personal',imported,importedAt:new Date().toISOString(),counts};
    if (via) profile.via = via;
    if (origin) {
      const after = await inspectSource(source,origin.browser);
      const versions = {};
      for (const kind of imported) {
        const version = origin.items[kind]?.version;
        if (!version || after.items[kind]?.version !== version || after.items[kind].busy) throw Error(changed);
        versions[kind] = version;
      }
      profile.source = {id:origin.id,browser:origin.browser,name:origin.name,versions};
    }
    if (!active()) throw Error('The active account changed.');
    profile.backup = await makeBackup(root,stage,profile,dest);
    profile.backedUpAt = new Date().toISOString();
    await fs.writeFile(path.join(stage,'profile.json'),JSON.stringify(profile));
    if (!active()) throw Error('The active account changed.');
    await fs.rename(stage,path.join(root,id));
    return describe(root,profile);
  } catch (error) { await fs.rm(stage,{recursive:true,force:true}); throw error; }
}

function ownerRoot(base, owner) { return path.join(base,createHash('sha256').update(owner).digest('hex')); }
async function readProfile(dir) {
  try { return JSON.parse(await fs.readFile(path.join(dir,'profile.json'),'utf8')); }
  catch (error) { if (error.code === 'ENOENT') throw Error('Personal profile not found. Reopen the list of profiles.'); throw error; }
}

// Profile names are labels the person chooses; 1–80 characters without control characters.
function profileName(name) {
  const value = typeof name === 'string' ? name.trim() : '';
  if (!value || value.length > 80 || /[\u0000-\u001f\u007f]/.test(value)) throw Error('Choose a profile name (up to 80 characters).');
  return value;
}
// A new import never takes the name of another profile in the account: "Name (2)", "Name (3)"…
async function availableName(root,name) {
  const taken = new Set((await localProfiles(root)).map(p => String(p.name).toLocaleLowerCase()));
  if (!taken.has(name.toLocaleLowerCase())) return name;
  for (let n = 2; ; n++) {
    const suffix = ' (' + n + ')';
    const candidate = name.slice(0,80 - suffix.length).trimEnd() + suffix;
    if (!taken.has(candidate.toLocaleLowerCase())) return candidate;
  }
}

async function saveMetadata(dir, profile) {
  const temp = path.join(dir,'.meta-' + randomUUID());
  try {
    await fs.writeFile(temp,JSON.stringify(profile),{flag:'wx',mode:0o600});
    await fs.rename(temp,path.join(dir,'profile.json'));
  } finally { await fs.rm(temp,{force:true}); }
}

const ongoingBackups = new Map();
const wizardWindows = new Map();
function watchWizard(child,root,id,current,scope,autoBackup) {
  const dir = path.join(root,id);
  wizardWindows.set(dir,child);
  child.once('exit', async code => {
    if (wizardWindows.get(dir) !== child) return;
    wizardWindows.delete(dir);
    if (!autoBackup || code !== 0 || !current()) return;
    try {
      await backupExisting(root,id,current);
      if (current()) scope.window.webContents.send('personal-profiles:changed',id);
    } catch { /* Keep the pending marker so the user can retry. */ }
  });
}
async function backupExisting(root,id,current) {
  const dir = path.join(root,id);
  if (wizardWindows.has(dir)) throw Error('Close the profile browser, then finish the backup.');
  if (ongoingBackups.has(dir)) return ongoingBackups.get(dir);
  const job = (async () => {
    const profile = await readProfile(dir);
    if (profile.backup && !profile.pendingBackup) return describe(root,profile);
    const stage = await fs.mkdtemp(path.join(root,'.backup-'));
    try {
      // Sessions go into the archive only for profiles that imported them on purpose.
      const kinds = categories.filter(k => k !== 'cookies' || profile.imported?.includes('cookies'));
      const imported = await snapshot(path.join(dir,'browser','Default'),path.join(stage,'snapshot'),kinds);
      if (!current()) throw Error('The active account changed.');
      const updated = {...profile,imported,pendingBackup:false,counts:await countItems(path.join(stage,'snapshot'),imported),backedUpAt:new Date().toISOString()};
      updated.backup = await makeBackup(root,stage,updated,path.join(stage,'snapshot'));
      if (!current()) throw Error('The active account changed.');
      const archive = path.join(dir,updated.backup.archive);
      await fs.rename(path.join(stage,updated.backup.archive),archive);
      try { await saveMetadata(dir,updated); }
      catch (error) { await fs.rm(archive,{force:true}); throw error; }
      return describe(root,updated);
    } finally { await fs.rm(stage,{recursive:true,force:true}); }
  })();
  ongoingBackups.set(dir,job);
  try { return await job; }
  finally { ongoingBackups.delete(dir); }
}

async function restoreProfile(root,archive,key,current) {
  await fs.mkdir(root,{recursive:true,mode:0o700});
  const stage = await fs.mkdtemp(path.join(root,'.restore-'));
  try {
    const {name,selected} = await readArchive(archive,key,stage);
    if (!current()) throw Error('The active account changed.');
    return await importProfile(root,stage,name,selected,current,undefined,'archive');
  } finally { await fs.rm(stage,{recursive:true,force:true}); }
}

async function localProfiles(root) {
  let entries;
  try { entries = await fs.readdir(root, {withFileTypes:true}); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  return Promise.all(entries.filter(entry => entry.isDirectory() && uuid.test(entry.name)).map(async entry => {
    const profile = JSON.parse(await fs.readFile(path.join(root,entry.name,'profile.json'),'utf8'));
    if (profile.id !== entry.name) throw Error('Invalid local profile reference.');
    return describe(root,profile);
  }));
}

// Profiles imported before counts and dates were recorded get them once, from what the
// profile itself holds and when its folder was created.
async function completeDetails(root,profile) {
  if ((profile.counts && profile.importedAt) || !profile.imported?.length) return profile;
  const dir = path.join(root,profile.id);
  if (wizardWindows.has(dir) || ongoingBackups.has(dir)) return profile;
  try {
    const counts = profile.counts ?? await countItems(path.join(dir,'browser','Default'),profile.imported);
    const stat = await fs.stat(dir);
    // Re-read right before saving, so a rename made while counting is kept.
    const stored = await readProfile(dir);
    const updated = {...stored,counts:stored.counts ?? counts,importedAt:stored.importedAt ?? new Date(stat.birthtimeMs || stat.mtimeMs).toISOString()};
    if (!updated.backedUpAt && updated.backup) updated.backedUpAt = updated.importedAt;
    await saveMetadata(dir,updated);
    return describe(root,updated);
  } catch { return profile; /* Details are informational; the list still shows the profile. */ }
}

// Chromium keeps SingletonLock (a link to "host-pid") in a profile it has open. A lock whose
// process has gone is left over from a crash and does not block.
async function browserOpen(dir) {
  let target;
  try { target = await fs.readlink(path.join(dir,'browser','SingletonLock')); }
  catch (error) { if (['ENOENT','EINVAL'].includes(error.code)) return false; throw error; }
  const pid = Number(/-(\d+)$/.exec(target)?.[1]);
  if (!pid) return true;
  try { process.kill(pid,0); return true; } catch (error) { return error.code === 'EPERM'; }
}
async function settledProfile(root,id) {
  const dir = path.join(root,id);
  if (wizardWindows.has(dir) || ongoingBackups.has(dir)) throw Error('A profile import or backup is already in progress.');
  const profile = await readProfile(dir);
  return {dir,profile};
}

// Copies what was imported into the ClawBrowser profile before its first start. The encrypted
// archive holds the import as it was made: a profile opened in Chrome since then has cookies
// encrypted with Chrome's key, which ClawBrowser cannot read.
async function seedProcessProfile(root,profile,dataDir) {
  if (await exists(dataDir)) return false; // Started before: keep its data.
  const dest = path.join(dataDir,'Default');
  const kinds = profile.imported?.filter(kind => categories.includes(kind)) ?? [];
  if (!kinds.length) { await fs.mkdir(dest,{recursive:true,mode:0o700}); return true; }
  const stage = await fs.mkdtemp(path.join(root,'.process-'));
  try {
    let source = path.join(root,profile.id,'browser','Default');
    const backup = describe(root,profile).backup;
    if (backup && await statFile(backup.archivePath) && await statFile(backup.keyPath)) {
      await readArchive(backup.archivePath,backup.keyPath,stage);
      source = stage;
    }
    try { await snapshot(source,dest,kinds); }
    catch (error) { await fs.rm(dataDir,{recursive:true,force:true}); throw error; }
    return true;
  } finally { await fs.rm(stage,{recursive:true,force:true}); }
}

const sourceCatalogues = new WeakMap();
const importingSources = new Set();

// Receipts contain an opaque source ID and file revisions. For profiles predating
// receipts, report a match only when the actual portable content is identical.
async function sourceStatus(root,source,profiles,digests = new Map()) {
  async function digest(file) {
    if (!digests.has(file)) digests.set(file,(async () => {
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(file)) hash.update(chunk);
      return hash.digest('hex');
    })());
    return digests.get(file);
  }
  const items = {};
  for (const [kind,item] of Object.entries(source.items)) {
    const prior = profiles.filter(p => p.source?.id === source.id && p.source.versions?.[kind]);
    let imported = !item.busy && !!item.version && prior.some(p => p.source.versions[kind] === item.version);
    if (source.browser === 'Firefox' || source.browser === 'Safari') {
      items[kind] = {imported,busy:item.busy,unreadable:item.unreadable,updated:!imported && prior.length > 0};
      continue;
    }
    let sourceTabs;
    if (!item.busy && !imported) {
      try {
        if (kind === 'tabs') {
          sourceTabs = await readTabs(source.dir);
          if (!sourceTabs.length) continue;
        } else if (!await hasPortableData(source.dir,kind)) continue;
      } catch (error) {
        const busy = error.code === 'EBUSY' || error.message === changed || [5,6].includes(error.errcode);
        items[kind] = {busy,unreadable:!busy,imported:false};
        continue;
      }
    }
    for (const legacy of profiles) {
      if (imported || item.busy) break;
      if (legacy.source || !legacy.imported?.includes(kind)) continue;
      const local = path.join(root,legacy.id,'browser','Default');
      try {
        if (kind === 'tabs') {
          const b = await readTabs(local);
          imported = sourceTabs.length === b.length && sourceTabs.every((url,i) => url === b[i]);
        } else {
          const a = path.join(source.dir,files[kind]), b = path.join(local,files[kind]);
          const [sa,sb] = await Promise.all([statFile(a),statFile(b)]);
          if (sa && sa.size === sb?.size) imported = await digest(a) === await digest(b);
        }
      } catch { /* An unavailable legacy copy cannot establish a match. */ }
    }
    items[kind] = {imported,busy:item.busy,updated:!imported && prior.length > 0};
  }
  const previouslyImported = profiles.some(p => p.source?.id === source.id) || Object.values(items).some(item => item.imported);
  return {id:source.id,browser:source.browser,name:source.name,items,previouslyImported};
}

// Counts the logins in a password export (Passwords app, Safari, Chrome or Firefox CSV)
// without keeping them. The browser's own password manager imports the file itself.
function countPasswords(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i+1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i+1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const header = (rows.shift() || []).map(h => h.replace(/^\uFEFF/,'').trim().toLowerCase());
  const column = names => header.findIndex(h => names.includes(h));
  const url = column(['url','website','origin','hostname','login_uri']), password = column(['password','login_password']);
  if (url < 0 || password < 0 || column(['username','user','login','account','login_username']) < 0) {
    throw Error('This is not a password export. Export the passwords as a CSV file from the Passwords app.');
  }
  return rows.filter(r => r[url]?.trim() && r[password]).length;
}
const passwordFiles = new WeakMap();

async function personalCommand({base, runtimeRoot, scope, current, dialog, shell, command, args}) {
  if (!scope?.owner.startsWith('account/') || !current()) throw Error('Sign in to import personal profiles.');
  const root = ownerRoot(base,scope.owner);
  if (command.startsWith('personal_profiles_agent_')) {
    return require('./agent-library.cjs').agentCommand({root,keyDirectory:keyDirectory(root),scope,current,dialog,args,action:command.slice('personal_profiles_agent_'.length)});
  }
  if (command === 'personal_profiles_list') {
    const profiles = await Promise.all((await localProfiles(root)).map(profile => completeDetails(root,profile)));
    return current() ? profiles : [];
  }
  // The ClawBrowser profile that runs this personal profile in Processes, or a free name for one.
  // The renderer creates it (no proxy, the real IP) after an import and assigns it to the workspace.
  if (command === 'personal_profiles_process_prepare' && uuid.test(args.id)) {
    if (!runtimeRoot) throw Error('Processes are not available.');
    const {profile} = await settledProfile(root,args.id);
    if (profile.process && await processProfileExists(runtimeRoot,profile.process)) return {name:profile.process,existing:true};
    return {name:await freeProcessName(runtimeRoot,profile.name),existing:false};
  }
  // Links the created profile and copies the imported data into it before its first start.
  if (command === 'personal_profiles_process_link' && uuid.test(args.id) && typeof args.process === 'string') {
    if (!runtimeRoot) throw Error('Processes are not available.');
    const {dir,profile} = await settledProfile(root,args.id);
    if (processSlug(args.process) !== args.process || !await processProfileExists(runtimeRoot,args.process)) throw Error('The process profile was not created.');
    if (!current()) throw Error('The active account changed.');
    await seedProcessProfile(root,profile,processDataDir(runtimeRoot,args.process));
    const linked = {...(await readProfile(dir)),process:args.process};
    await saveMetadata(dir,linked);
    return describe(root,linked);
  }
  if (command === 'personal_profiles_scan' || command === 'personal_profiles_choose_source') {
    let catalogue = sourceCatalogues.get(scope);
    if (!catalogue) { catalogue = new Map(); sourceCatalogues.set(scope,catalogue); }
    const profiles = await localProfiles(root);
    if (command === 'personal_profiles_choose_source') {
      const picked = await dialog.showOpenDialog(scope.window,{title:translate("Choose a browser profile folder"),properties:['openDirectory']});
      if (picked.canceled || !picked.filePaths.length) return null;
      if (!current()) throw Error('The active account changed.');
      const source = await inspectSource(picked.filePaths[0],'Selected folder');
      const known = catalogue.get(source.id);
      if (known) { source.browser = known.browser; source.name = known.name; }
      source.manual = true;
      catalogue.set(source.id,source);
      const result = await sourceStatus(root,source,profiles);
      if (!current()) throw Error('The active account changed.');
      return result;
    }
    const {sources,unavailable,needsAccess} = await findSources();
    for (const source of catalogue.values()) {
      if (!source.manual || sources.some(s => s.id === source.id)) continue;
      try { sources.push({...await inspectSource(source.dir,source.browser,source.name),manual:true}); }
      catch { unavailable.push(source.name); }
    }
    catalogue.clear();
    const digests = new Map();
    const results = [];
    for (const source of sources) {
      catalogue.set(source.id,source);
      results.push(await sourceStatus(root,source,profiles,digests));
    }
    if (!current()) throw Error('The active account changed.');
    return {sources:results,unavailable,needsAccess};
  }
  if (command === 'personal_profiles_import_bookmarks_file') {
    const title = translate("Choose an exported bookmarks file");
    const picked = await dialog.showOpenDialog(scope.window,{title,properties:['openFile'],filters:[{name:title,extensions:['html','htm']}]});
    if (picked.canceled || !picked.filePaths.length) return null;
    if (!current()) throw Error('The active account changed.');
    const file = picked.filePaths[0];
    if ((await fs.stat(file)).size > 64 * 1024 * 1024) throw Error('This bookmarks file is too large.');
    const {tree,count} = safari.fromHtml(await fs.readFile(file,'utf8'));
    if (!count) throw Error('No bookmarks were found in this file.');
    await fs.mkdir(root,{recursive:true,mode:0o700});
    const temp = await fs.mkdtemp(path.join(root,'.bookmarks-'));
    try {
      await fs.writeFile(path.join(temp,'Bookmarks'),JSON.stringify(tree),{mode:0o600});
      return await importProfile(root,temp,path.basename(file).replace(/\.html?$/i,'').trim().slice(0,80) || 'Bookmarks',['bookmarks'],current,undefined,'bookmarks');
    } finally { await fs.rm(temp,{recursive:true,force:true}); }
  }
  if (command === 'personal_profiles_open_privacy') {
    if (process.platform === 'darwin') await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles');
    return null;
  }
  if (command === 'personal_profiles_import_source') {
    const source = sourceCatalogues.get(scope)?.get(args.sourceId);
    if (!source) throw Error('Scan again to select a browser profile.');
    if (!Array.isArray(args.selected) || !args.selected.length || args.selected.some(k => !categories.includes(k))) throw Error('Select the data to import.');
    const lock = path.join(root,source.id);
    if (importingSources.has(lock)) throw Error('This source is already being imported.');
    importingSources.add(lock);
    try {
      const fresh = await inspectSource(source.dir,source.browser);
      if (fresh.id !== source.id) throw Error('The selected profile folder changed. Scan again.');
      const status = await sourceStatus(root,fresh,await localProfiles(root));
      const selected = [...new Set(args.selected)].filter(k => !status.items[k]?.imported);
      if (!selected.length) throw Error('The selected data has already been imported.');
      if (selected.some(k => status.items[k]?.busy)) throw Error(changed);
      if (selected.some(k => status.items[k]?.unreadable)) throw Error('The selected browser file cannot be read.');
      if (selected.some(k => !status.items[k] || fresh.items[k].version !== source.items[k]?.version)) throw Error('The source data changed. Scan again.');
      if (!current()) throw Error('The active account changed.');
      return await importProfile(root,fresh.dir,args.name,selected,current,fresh);
    } finally { importingSources.delete(lock); }
  }
  if (command === 'personal_profiles_import') {
    const {canceled,filePaths} = await dialog.showOpenDialog(scope.window, { title:translate("Choose a browser profile folder"), properties:['openDirectory'] });
    if (canceled || !filePaths.length) return null;
    if (!current()) throw Error('The active account changed.');
    const source = await inspectSource(filePaths[0],'Selected folder');
    return importProfile(root,source.dir,args.name,args.selected,current,source);
  }
  if (command === 'personal_profiles_restore') {
    const choose = async (title,extension) => {
      const result = await dialog.showOpenDialog(scope.window,{title,properties:['openFile'],filters:[{name:title,extensions:[extension]}]});
      if (!current()) throw Error('The active account changed.');
      return result.canceled ? undefined : result.filePaths[0];
    };
    const archive = await choose(translate("Choose your encrypted profile archive"),'nbarchive');
    if (!archive) return null;
    const key = await choose(translate("Choose the recovery key for this archive"),'nbkey');
    return key ? restoreProfile(root,archive,key,current) : null;
  }
  if (command === 'personal_profiles_rename' && uuid.test(args.id)) {
    const name = profileName(args.name);
    const {dir,profile} = await settledProfile(root,args.id);
    if (profile.name === name) return describe(root,profile);
    const others = (await localProfiles(root)).filter(p => p.id !== profile.id);
    if (others.some(p => String(p.name).toLocaleLowerCase() === name.toLocaleLowerCase())) throw Error('Another personal profile already has this name.');
    if (!current()) throw Error('The active account changed.');
    // The encrypted archive keeps the name it was created with; a restore brings that name back.
    const renamed = {...profile,name};
    await saveMetadata(dir,renamed);
    return describe(root,renamed);
  }
  if (command === 'personal_profiles_recovery_info' && uuid.test(args.id)) {
    const profile = describe(root,await readProfile(path.join(root,args.id)));
    if (!profile.backup) throw Error('This profile has no encrypted archive yet.');
    const file = async location => {
      const stat = await statFile(location);
      if (!stat) return;
      // The folder as people read it: the home folder shown as ~.
      const home = os.homedir(), folder = path.dirname(location);
      const shown = folder === home || folder.startsWith(home + path.sep) ? '~' + folder.slice(home.length) : folder;
      return {name:path.basename(location),path:location,folder:shown,size:stat.size,modifiedAt:new Date(stat.mtimeMs).toISOString()};
    };
    const [archive,key] = await Promise.all([file(profile.backup.archivePath),file(profile.backup.keyPath)]);
    return {archive,key,backedUpAt:profile.backedUpAt ?? archive?.modifiedAt,imported:profile.imported,counts:profile.counts ?? {}};
  }
  if (command === 'personal_profiles_save_recovery' && uuid.test(args.id) && ['archive','key'].includes(args.file)) {
    const profile = describe(root,await readProfile(path.join(root,args.id)));
    const file = args.file === 'key' ? profile.backup?.keyPath : profile.backup?.archivePath;
    if (!file || !await statFile(file)) throw Error('Recovery file not found. Use your saved copy.');
    const title = args.file === 'key' ? translate("Save the recovery key") : translate("Save the encrypted archive");
    const picked = await dialog.showSaveDialog(scope.window,{title,defaultPath:path.basename(file)});
    if (picked.canceled || !picked.filePath) return false;
    if (!current()) throw Error('The active account changed.');
    if (path.resolve(picked.filePath) === path.resolve(file)) return true;
    await fs.copyFile(file,picked.filePath);
    return true;
  }
  // The profile folder holds its encrypted archive, so both go to the Trash together.
  if (command === 'personal_profiles_delete' && uuid.test(args.id)) {
    const {dir} = await settledProfile(root,args.id);
    const open = Error('Close the browser window of this profile, then delete it.');
    if (await browserOpen(dir)) throw open;
    if (!current()) throw Error('The active account changed.');
    // Windows has no SingletonLock: there an open browser keeps its files in use instead.
    try { await shell.trashItem(dir); }
    catch (error) { if (process.platform === 'win32' && await statFile(path.join(dir,'profile.json'))) throw open; throw error; }
    return true;
  }
  if (command === 'personal_profiles_backup' && uuid.test(args.id)) return backupExisting(root,args.id,current);
  if (command === 'personal_profiles_reveal' && uuid.test(args.id)) {
    const profile = describe(root,await readProfile(path.join(root,args.id)));
    const file = args.file === 'key' ? profile.backup?.keyPath : args.file === 'archive' ? profile.backup?.archivePath : undefined;
    if (!file || !await statFile(file)) throw Error('Recovery file not found. Use your saved copy.');
    if (!current()) throw Error('The active account changed.');
    shell.showItemInFolder(file);
    return;
  }
  if (command === 'personal_profiles_native_import' && !args.id) {
    const name = await availableName(root,profileName(args.name));
    const executable = await findBrowser();
    const profile = { id:randomUUID(), name, kind:'personal', imported:[], pendingBackup:true, importedAt:new Date().toISOString() };
    const dir = path.join(root,profile.id);
    if (!current()) throw Error('The active account changed.');
    await fs.mkdir(dir,{recursive:true,mode:0o700});
    try {
      await fs.writeFile(path.join(dir,'profile.json'),JSON.stringify(profile));
      const child = await openBrowser(path.join(dir,'browser'),importPage(executable),executable);
      watchWizard(child,root,profile.id,current,scope,true);
    } catch (error) { await fs.rm(dir,{recursive:true,force:true}); throw error; }
    return profile;
  }
  if (command === 'personal_profiles_native_import' && uuid.test(args.id)) {
    const {dir,profile} = await settledProfile(root,args.id);
    if (!current()) throw Error('The active account changed.');
    const executable = await findBrowser();
    const pending = {...profile,pendingBackup:true};
    await saveMetadata(dir,pending);
    try {
      const child = await openBrowser(path.join(dir,'browser'),importPage(executable),executable);
      // An existing browser can receive this launch and let the second process exit
      // immediately. Only the user can confirm that its import wizard has finished.
      watchWizard(child,root,profile.id,current,scope,false);
    } catch (error) { await saveMetadata(dir,profile); throw error; }
    return describe(root,pending);
  }
  if (command === 'personal_profiles_open_passwords_app') {
    if (process.platform !== 'darwin') throw Error('Export the passwords as a CSV file from the browser that saved them.');
    // macOS 15 and later have a Passwords app; macOS 12–14 keep passwords in System Settings.
    const app = '/System/Applications/Passwords.app';
    if (await fs.stat(app).catch(() => undefined)) {
      const failure = await shell.openPath(app);
      if (failure) throw Error(failure);
    } else await shell.openExternal('x-apple.systempreferences:com.apple.Passwords-Settings.extension');
    return null;
  }
  if (command === 'personal_profiles_import_passwords' && uuid.test(args.id)) {
    const {dir} = await settledProfile(root,args.id);
    const title = translate("Choose the exported passwords file");
    const picked = await dialog.showOpenDialog(scope.window,{title,properties:['openFile'],filters:[{name:title,extensions:['csv']}]});
    if (picked.canceled || !picked.filePaths.length) return null;
    if (!current()) throw Error('The active account changed.');
    const file = picked.filePaths[0];
    if ((await fs.stat(file)).size > 32 * 1024 * 1024) throw Error('This passwords file is too large.');
    const count = countPasswords(await fs.readFile(file,'utf8'));
    if (!count) throw Error('No passwords were found in this file.');
    const executable = await findBrowser();
    if (!current()) throw Error('The active account changed.');
    await openBrowser(path.join(dir,'browser'),passwordsPage(executable),executable);
    passwordFiles.set(scope,file);
    return {count,file:path.basename(file)};
  }
  if (command === 'personal_profiles_trash_passwords_file') {
    const file = passwordFiles.get(scope);
    if (!file) return false;
    passwordFiles.delete(scope);
    await shell.trashItem(file);
    return true;
  }
  throw Error('Unknown personal profile action.');
}
module.exports = { personalCommand, tabUrls, readTabs, importProfile, ownerRoot, restoreProfile, countPasswords };
