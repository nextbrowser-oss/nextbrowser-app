const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { webAddress } = require('./firefox-session.cjs');
const { importHistory,fileError,chromiumEpoch } = require('./personal-firefox.cjs');

// Safari stores visit times in seconds since 2001; Chromium uses microseconds since 1601.
const safariEpoch = 978307200 + 11644473600;

// Reads the strings, arrays and dictionaries of a binary property list, which is all bookmarks need.
function readPlist(buf) {
  const bad = () => Error('Unrecognized Safari bookmark file.');
  if (buf.length < 40 || buf.toString('latin1',0,8) !== 'bplist00') throw bad();
  const t = buf.length - 32, offSize = buf[t+6], refSize = buf[t+7];
  const count = Number(buf.readBigUInt64BE(t+8)), table = Number(buf.readBigUInt64BE(t+24));
  const uint = (at,size) => { let n = 0; for (let i = 0; i < size; i++) n = n * 256 + buf[at+i]; return n; };
  function object(ref,depth) {
    if (ref >= count || depth > 200) throw bad();
    let at = uint(table + ref * offSize,offSize);
    const type = buf[at] >> 4;
    let len = buf[at++] & 15;
    if (len === 15 && [4,5,6,10,13].includes(type)) { const size = 1 << (buf[at] & 15); len = uint(at+1,size); at += 1 + size; }
    const refs = start => Array.from({length:len},(_,i) => object(uint(start + i * refSize,refSize),depth+1));
    if (type === 5) return buf.toString('latin1',at,at+len);
    if (type === 6) return Buffer.from(buf.subarray(at,at+len*2)).swap16().toString('utf16le');
    if (type === 10) return refs(at);
    if (type === 13) { const values = refs(at + len * refSize); return Object.fromEntries(refs(at).map((k,i) => [k,values[i]])); }
    return null;
  }
  return object(Number(buf.readBigUInt64BE(t+16)),0);
}

// Builds a Chromium Bookmarks file; Chromium rejects files nested deeper than its JSON limit.
function builder() {
  let serial = 0, count = 0;
  const added = String(chromiumEpoch + BigInt(Date.now()) * 1000n);
  const folder = (name,parent) => {
    const node = {id:String(++serial),name,type:'folder',children:[]};
    parent?.children.push(node);
    return node;
  };
  const roots = {bookmark_bar:folder('Bookmarks bar'),other:folder('Other bookmarks'),synced:folder('Mobile bookmarks')};
  function link(parent,name,href) {
    const url = webAddress(href);
    if (!url) return;
    parent.children.push({id:String(++serial),name:name || url,type:'url',url,date_added:added});
    count++;
  }
  return {roots,folder,link,done:() => ({tree:{version:1,roots},count})};
}

function bookmarks(root) {
  const {roots,folder,link,done} = builder();
  function fill(items,target,depth) {
    if (!Array.isArray(items) || depth > 150) return;
    for (const item of items) {
      if (item?.WebBookmarkType === 'WebBookmarkTypeList') {
        fill(item.Children,folder(item.Title === 'com.apple.ReadingList' ? 'Reading List' : item.Title || '',target),depth+1);
      } else if (item?.WebBookmarkType === 'WebBookmarkTypeLeaf') link(target,item.URIDictionary?.title,item.URLString);
    }
  }
  for (const item of root?.Children || []) {
    if (item?.Title === 'BookmarksBar') fill(item.Children,roots.bookmark_bar,0);
    else if (item?.Title === 'BookmarksMenu') fill(item.Children,roots.other,0);
    else fill([item],roots.other,0);
  }
  return done();
}

// Reads the HTML bookmark export of Safari (File > Export > Bookmarks) and other browsers.
function fromHtml(html) {
  const {roots,folder,link,done} = builder();
  const text = s => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi,(m,e) => {
    const code = e[0] === '#' ? parseInt(e[1].toLowerCase() === 'x' ? e.slice(2) : e.slice(1),e[1].toLowerCase() === 'x' ? 16 : 10) : 0;
    if (e[0] === '#') return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    return {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"}[e.toLowerCase()];
  }).trim();
  const stack = [];
  let next;
  for (const [,close,tag,attrs,body] of html.matchAll(/<(\/?)(dl|h3|a)\b([^>]*)>([^<]*)/gi)) {
    const parent = stack.at(-1) || roots.other;
    const kind = tag.toLowerCase();
    if (kind === 'dl') {
      if (close) stack.pop();
      else stack.push(stack.length < 150 && next || parent);
      next = undefined;
    } else if (!close && kind === 'h3') {
      next = /\bPERSONAL_TOOLBAR_FOLDER\s*=\s*"true"/i.test(attrs) && stack.length <= 1 ? roots.bookmark_bar : folder(text(body),parent);
    } else if (!close) {
      link(parent,text(body),text(/\bHREF\s*=\s*"([^"]*)"/i.exec(attrs)?.[1] || ''));
      next = undefined;
    }
  }
  return done();
}

function history(dir) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(dir,'History.db'),{readOnly:true,allowExtension:false});
  db.exec('PRAGMA trusted_schema=OFF');
  return db;
}

function* visits(db) {
  const rows = db.prepare('SELECT i.url,v.title,v.visit_time FROM history_visits v JOIN history_items i ON i.id=v.history_item '
    + 'WHERE v.load_successful AND v.redirect_destination IS NULL ORDER BY v.id');
  for (const row of rows.iterate()) {
    if (Number.isFinite(row.visit_time)) yield {url:row.url,title:row.title,time:BigInt(Math.round((row.visit_time + safariEpoch) * 1e6)),transition:0};
  }
}

const containerLibrary = library => path.join(library,'Containers','com.apple.Safari','Data','Library');
const profileId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function exists(file) { return !!await fs.lstat(file).catch(e => { if (e.code !== 'ENOENT') throw e; }); }

// Safari 17 and later list profiles in SafariTabs.db (subtype 2). Safari 17–26 keep a
// profile's History.db under external_uuid and Safari 27 under server_id; cookies stay
// under the lowercased external_uuid in either case. Safari 15–16 only have the default.
async function profileRows(data) {
  const file = path.join(data,'Safari','SafariTabs.db');
  if (!await exists(file)) return [];
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file,{readOnly:true,allowExtension:false});
  try {
    db.exec('PRAGMA trusted_schema=OFF');
    const server = db.prepare("SELECT 1 FROM pragma_table_info('bookmarks') WHERE name = 'server_id'").get() ? 'server_id' : 'NULL';
    return db.prepare(`SELECT external_uuid AS uuid,${server} AS server,title FROM bookmarks WHERE subtype = 2 AND external_uuid != 'DefaultProfile'`).all()
      .filter(row => typeof row.uuid === 'string' && profileId.test(row.uuid));
  } finally { db.close(); }
}

async function namedProfiles(library) {
  const data = containerLibrary(library), found = [];
  for (const row of await profileRows(data)) {
    const folders = [row.server,row.uuid].filter(id => typeof id === 'string' && profileId.test(id)).map(id => path.join(data,'Safari','Profiles',id));
    let dir;
    for (const folder of folders) if (await exists(path.join(folder,'History.db'))) { dir = folder; break; }
    for (const folder of folders) if (!dir && await exists(folder)) dir = folder;
    if (dir) found.push({dir,name:(typeof row.title === 'string' && row.title.trim().slice(0,60)) || 'Profile ' + row.uuid.slice(0,8).toLowerCase()});
  }
  return found;
}

// Where a Safari data folder's shared files live: the sandbox container's Library and the
// profile's external_uuid (undefined for the default profile).
async function locate(dir) {
  const parent = path.dirname(dir);
  if (path.basename(dir) === 'Safari' && await exists(path.join(parent,'Containers'))) return {library:parent,data:containerLibrary(parent)};
  if (path.basename(parent) !== 'Profiles' || !profileId.test(path.basename(dir))) return;
  const data = path.dirname(path.dirname(parent)), id = path.basename(dir).toLowerCase();
  let uuid = path.basename(dir);
  try {
    const row = (await profileRows(data)).find(r => r.uuid.toLowerCase() === id || String(r.server).toLowerCase() === id);
    if (row) uuid = row.uuid;
  } catch { /* Without the profile list, the folder name is the best guess. */ }
  return {data,uuid};
}

// The cookie stores that belong to a Safari data folder, most current first.
async function cookieFiles(dir) {
  const place = await locate(dir);
  if (!place) return [];
  if (!place.uuid) return [path.join(place.data,'Cookies','Cookies.binarycookies'),path.join(place.library,'Cookies','Cookies.binarycookies')];
  const store = path.join(place.data,'WebKit','WebsiteDataStore');
  return [...new Set([place.uuid.toLowerCase(),place.uuid])].map(name => path.join(store,name,'Cookies','Cookies.binarycookies'));
}

// Open tabs of a profile's open windows in SafariTabs.db (Safari 15 and later). A tab is a
// type 0 row inside a window's tab group; private windows keep theirs in a separate group.
// Safari 15–16 have no profiles; Safari 17+ ties each window to one with active_profile_id.
async function openTabs(dir) {
  const place = await locate(dir);
  const file = place && path.join(place.data,'Safari','SafariTabs.db');
  if (!file || !await exists(file)) return [];
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file,{readOnly:true,allowExtension:false});
  try {
    db.exec('PRAGMA trusted_schema=OFF');
    const columns = table => db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(c => c.name);
    const windowColumns = columns('windows');
    if (!windowColumns.includes('local_tab_group_id')) return [];
    let profile;
    if (windowColumns.includes('active_profile_id')) {
      const uuid = place.uuid ?? 'DefaultProfile';
      profile = db.prepare('SELECT id FROM bookmarks WHERE subtype = 2 AND external_uuid = ? COLLATE NOCASE').get(uuid)?.id;
      if (profile === undefined && place.uuid) return [];
    }
    const mine = profile === undefined ? '1' : place.uuid ? 'w.active_profile_id = ?' : '(w.active_profile_id = ? OR w.active_profile_id IS NULL)';
    const params = profile === undefined ? [] : [profile];
    const groups = new Set();
    const windows = db.prepare('SELECT w.id,w.local_tab_group_id AS local,w.active_tab_group_id AS active,w.private_tab_group_id AS private FROM windows w '
      + 'WHERE w.date_closed IS NULL AND ' + mine + ' ORDER BY w.id').all(...params);
    const privateGroups = new Set(db.prepare('SELECT private_tab_group_id AS id FROM windows').all().map(r => r.id));
    for (const w of windows) for (const id of [w.local,w.active]) if (id != null && !privateGroups.has(id)) groups.add(id);
    if (profile !== undefined && columns('windows_profiles').includes('profile_id')) {
      for (const {id} of db.prepare('SELECT active_tab_group_id AS id FROM windows_profiles WHERE profile_id = ?').all(profile)) {
        if (id != null && !privateGroups.has(id)) groups.add(id);
      }
    }
    // Pinned tabs sit in a top-level folder named "pinned" and belong to the default profile.
    const pinned = place.uuid ? [] : db.prepare("SELECT id FROM bookmarks WHERE parent = 0 AND type = 1 AND title = 'pinned'").all().map(r => r.id);
    const urls = [];
    const tabs = db.prepare('SELECT url FROM bookmarks WHERE parent = ? AND type = 0 AND deleted = 0 ORDER BY order_index,id');
    for (const group of [...pinned,...groups]) {
      for (const {url} of tabs.iterate(group)) {
        const address = typeof url === 'string' && webAddress(url);
        if (address) urls.push(address);
      }
    }
    return urls;
  } finally { db.close(); }
}

async function cookieStore(dir) {
  for (const file of await cookieFiles(dir)) {
    const stat = await fs.lstat(file).catch(e => { if (e.code !== 'ENOENT') throw e; });
    if (stat?.isFile() && stat.size) return file;
  }
}

// Reads Safari's Cookies.binarycookies: big-endian page table, little-endian records with
// string offsets and times in seconds since 2001. Only Secure (1) and HttpOnly (4) flags are known.
function readCookies(buf) {
  const bad = () => Error('Unrecognized Safari cookie file.');
  if (buf.length < 8 || buf.toString('latin1',0,4) !== 'cook') throw bad();
  const pages = buf.readUInt32BE(4);
  if (8 + pages * 4 > buf.length) throw bad();
  const cookies = [];
  let at = 8 + pages * 4;
  for (let p = 0; p < pages; p++) {
    const size = buf.readUInt32BE(8 + p * 4);
    if (size < 12 || at + size > buf.length) throw bad();
    const page = buf.subarray(at,at + size);
    at += size;
    if (page.readUInt32BE(0) !== 0x100) throw bad();
    const count = page.readUInt32LE(4);
    if (8 + count * 4 > page.length) throw bad();
    for (let i = 0; i < count; i++) {
      const start = page.readUInt32LE(8 + i * 4);
      if (start + 56 > page.length) throw bad();
      const length = page.readUInt32LE(start);
      if (length < 56 || start + length > page.length) throw bad();
      const record = page.subarray(start,start + length);
      const text = field => {
        const from = record.readUInt32LE(field), end = record.indexOf(0,from);
        if (from < 56 || from >= record.length || end < 0) throw bad();
        return record.toString('utf8',from,end);
      };
      const flags = record.readUInt32LE(8);
      cookies.push({domain:text(16),name:text(20),path:text(24),value:text(28),secure:!!(flags & 1),httpOnly:!!(flags & 4),
        expires:record.readDoubleLE(40),created:record.readDoubleLE(48)});
    }
  }
  return cookies;
}

const chromiumTime = seconds => BigInt(Math.round((seconds + safariEpoch) * 1e6));
const cookieText = /^[\x21-\x7e\x80-\uffff][\x20-\x7e\x80-\uffff]*$/;
function transferable(cookies,now = Date.now() / 1000 - 978307200) {
  return cookies.filter(c => Number.isFinite(c.expires) && c.expires > now && Number.isFinite(c.created)
    && /^\.?[a-z0-9_-]+(\.[a-z0-9_-]+)*$/i.test(c.domain)
    && cookieText.test(c.name) && (c.value === '' || /^[\x20-\x7e\x80-\uffff]*$/.test(c.value)) && c.path.startsWith('/')
    && (!/^__(Secure|Host)-/i.test(c.name) || c.secure) && (!/^__Host-/i.test(c.name) || (!c.domain.startsWith('.') && c.path === '/')));
}

// Chromium reads cookies whose encrypted_value is empty from the plain value column and
// encrypts them itself. Version 23 opens in older Chromium builds and newer ones upgrade it.
function writeCookies(cookies,dest) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(dest,'Cookies'),{allowExtension:false});
  let count = 0;
  try {
    db.exec(`CREATE TABLE meta(key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY, value LONGVARCHAR);
      CREATE TABLE cookies(creation_utc INTEGER NOT NULL,host_key TEXT NOT NULL,top_frame_site_key TEXT NOT NULL,name TEXT NOT NULL,value TEXT NOT NULL,encrypted_value BLOB NOT NULL,path TEXT NOT NULL,expires_utc INTEGER NOT NULL,is_secure INTEGER NOT NULL,is_httponly INTEGER NOT NULL,last_access_utc INTEGER NOT NULL,has_expires INTEGER NOT NULL,is_persistent INTEGER NOT NULL,priority INTEGER NOT NULL,samesite INTEGER NOT NULL,source_scheme INTEGER NOT NULL,source_port INTEGER NOT NULL,last_update_utc INTEGER NOT NULL,source_type INTEGER NOT NULL,has_cross_site_ancestor INTEGER NOT NULL);
      CREATE UNIQUE INDEX cookies_unique_index ON cookies(host_key, top_frame_site_key, has_cross_site_ancestor, name, path, source_scheme, source_port);
      INSERT INTO meta VALUES ('version','23'),('last_compatible_version','23');
      BEGIN`);
    // Safari records neither SameSite, source scheme nor port: leave them unspecified (-1, 0, -1).
    const insert = db.prepare(`INSERT OR REPLACE INTO cookies VALUES (?,?,'',?,?,X'',?,?,?,?,?,1,1,1,-1,0,-1,?,0,0)`);
    for (const c of transferable(cookies)) {
      const created = chromiumTime(c.created);
      insert.run(created,c.domain.toLowerCase(),c.name,c.value,c.path,chromiumTime(c.expires),c.secure ? 1 : 0,c.httpOnly ? 1 : 0,created,created);
      count++;
    }
    db.exec('COMMIT');
  } finally { db.close(); }
  return count;
}

// macOS shows file details in ~/Library/Safari but refuses to open them without Full Disk Access.
async function inspect(dir) {
  for (const name of ['Bookmarks.plist','History.db']) {
    const file = await fs.open(path.join(dir,name)).catch(e => {
      if (e.code === 'EPERM' || e.code === 'EACCES') throw Object.assign(Error('Allow Full Disk Access for NextBrowser in System Settings to read Safari data, then reopen NextBrowser.'),{code:e.code});
      if (e.code !== 'ENOENT') throw e;
    });
    await file?.close();
  }
  const items = {};
  try {
    const file = await fs.readFile(path.join(dir,'Bookmarks.plist'));
    if (bookmarks(readPlist(file)).count) items.bookmarks = {version:createHash('sha256').update(file).digest('hex')};
  } catch (e) { if (e.code !== 'ENOENT') items.bookmarks = fileError(e); }
  const stat = await fs.lstat(path.join(dir,'History.db')).catch(e => { if (e.code !== 'ENOENT') throw e; });
  let db;
  try {
    if (stat?.isFile() && stat.size) {
      db = history(dir);
      const {n,id,revision} = db.prepare('SELECT COUNT(*) AS n,MAX(id) AS id,MAX(visit_time) AS revision FROM history_visits').get();
      const rows = visits(db), any = n && !rows.next().done;
      rows.return();
      if (any) items.history = {version:[n,id,revision].join('|')};
    }
  } catch (e) { items.history = fileError(e); } finally { db?.close(); }
  try {
    const urls = await openTabs(dir);
    if (urls.length) items.tabs = {version:createHash('sha256').update(urls.join('\n')).digest('hex')};
  } catch (e) { items.tabs = fileError(e); }
  try {
    const file = await cookieStore(dir);
    if (file) {
      const raw = await fs.readFile(file);
      if (transferable(readCookies(raw)).length) items.cookies = {version:createHash('sha256').update(raw).digest('hex')};
    }
  } catch (e) { items.cookies = e.code ? fileError(e) : {busy:false,unreadable:true}; }
  return items;
}

async function snapshot(dir,dest,selected,writeTabSession) {
  await fs.mkdir(dest,{recursive:true,mode:0o700});
  const imported = [];
  for (const kind of new Set(selected)) {
    if (kind === 'bookmarks') {
      const {tree,count} = bookmarks(readPlist(await fs.readFile(path.join(dir,'Bookmarks.plist'))));
      if (!count) continue;
      await fs.writeFile(path.join(dest,'Bookmarks'),JSON.stringify(tree),{mode:0o600});
    } else if (kind === 'history') {
      const db = history(dir);
      try {
        db.exec('BEGIN');
        if (!await importHistory(visits(db),dest)) throw Error('No transferable Safari visits were found.');
      } finally { db.close(); }
    } else if (kind === 'tabs') {
      const urls = await openTabs(dir);
      if (!urls.length) continue;
      await writeTabSession(dest,urls);
    } else if (kind === 'cookies') {
      const file = await cookieStore(dir);
      if (!file) continue;
      if (!writeCookies(readCookies(await fs.readFile(file)),dest)) { await fs.rm(path.join(dest,'Cookies'),{force:true}); continue; }
    } else throw Error('Unsupported Safari data type.');
    imported.push(kind);
  }
  if (!imported.length) throw Error('No selected Safari data was found. Scan again.');
  return imported;
}

module.exports = {inspect,snapshot,readPlist,fromHtml,namedProfiles,readCookies,cookieFiles};
