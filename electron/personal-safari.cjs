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
  return items;
}

async function snapshot(dir,dest,selected) {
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
    } else throw Error('Unsupported Safari data type.');
    imported.push(kind);
  }
  if (!imported.length) throw Error('No selected Safari data was found. Scan again.');
  return imported;
}

module.exports = {inspect,snapshot,readPlist,fromHtml};
