const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const {findSources,browserRoots} = require('./personal-sources.cjs');
const {personalCommand,ownerRoot,importProfile} = require('./personal-profiles.cjs');

test('discovery, partial imports, historical matches, account isolation and a changing source',async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),'nb-discovery-'));
  t.after(() => fs.rm(tmp,{recursive:true,force:true}));
  const [chrome] = browserRoots('win32',tmp,{LOCALAPPDATA:tmp});
  const source = path.join(chrome.dir,'Profile 2');
  await fs.mkdir(source,{recursive:true});
  await fs.mkdir(path.join(chrome.dir,'System Profile'));
  await fs.mkdir(path.join(chrome.dir,'Default'));
  const writeBookmarks = text => fs.writeFile(path.join(source,'Bookmarks'),JSON.stringify({roots:{bookmark_bar:{type:'folder',children:[{type:'url',url:'https://fixture.invalid/'+text}]}}}));
  await writeBookmarks('first');
  const { DatabaseSync } = require('node:sqlite');
  const history = new DatabaseSync(path.join(source,'History'));
  history.exec('CREATE TABLE urls (id INTEGER); INSERT INTO urls VALUES (1)'); history.close();
  const bookmarksOnly = await findSources([chrome]);
  assert.deepEqual(bookmarksOnly.sources.map(s => s.name).sort(),['Default','Profile 2']);
  await fs.writeFile(path.join(source,'Preferences'),JSON.stringify({profile:{name:'Work'}}));
  const base = path.join(tmp,'personal');
  function client(owner) {
    const scope = {owner:'account/'+owner};
    return (action,args={}) => personalCommand({scope,base,current:()=>true,args,command:'personal_profiles_'+action,
      dialog:{showOpenDialog:async () => ({filePaths:[source]})}});
  }
  const user = client('one');
  let info = await user('choose_source');
  assert.equal(info.name,'Work (Profile 2)');
  assert.deepEqual(Object.keys(info.items).sort(),['bookmarks','history']);
  assert.equal(info.items.bookmarks.imported,false);
  const args = {sourceId:info.id,selected:['bookmarks'],name:'My source'};
  const both = await Promise.allSettled([user('import_source',args),user('import_source',args)]);
  assert.equal(both.filter(r => r.status === 'fulfilled').length,1);
  assert.equal((await user('list')).length,1);
  info = await client('one')('choose_source');
  assert.equal(info.items.bookmarks.imported,true); assert.equal(info.items.history.imported,false);
  await assert.rejects(user('import_source',args),/already been imported/);
  const other = client('two');
  assert.equal((await other('choose_source')).items.bookmarks.imported,false);
  // A profile from before the scanner has no source metadata.
  await importProfile(ownerRoot(base,'account/two'),source,'Older profile',['bookmarks']);
  assert.equal((await other('choose_source')).items.bookmarks.imported,true);
  await writeBookmarks('second-and-different');
  await assert.rejects(user('import_source',args),/changed/);
  info = await user('choose_source');
  assert.ok(info.items.bookmarks.updated && !info.items.bookmarks.imported);
  assert.equal((await other('choose_source')).items.bookmarks.imported,false);
  await fs.writeFile(path.join(source,'History-wal'),'test busy');
  assert.equal((await user('choose_source')).items.history.busy,true);
  await assert.rejects(user('import_source',{...args,selected:['history']}),/Close that browser/);
  await assert.rejects(user('import_source',{...args,sourceId:tmp}),/Scan again/);
});

// Encodes strings, arrays and dictionaries as a binary property list, like Safari's Bookmarks.plist.
function bplist(root) {
  const objects = [];
  const add = value => {
    const index = objects.push(null) - 1;
    if (typeof value === 'string') {
      const ascii = /^[\x00-\x7f]*$/.test(value);
      const data = ascii ? Buffer.from(value,'latin1') : Buffer.from(value,'utf16le').swap16();
      objects[index] = [ascii ? 5 : 6,ascii ? data.length : data.length / 2,data];
    } else if (Array.isArray(value)) objects[index] = [10,value.length,value.map(add)];
    else { const keys = Object.keys(value); objects[index] = [13,keys.length,[...keys.map(add),...keys.map(k => add(value[k]))]]; }
    return index;
  };
  add(root);
  const parts = [Buffer.from('bplist00')], offsets = [];
  let size = 8;
  for (const [type,len,body] of objects) {
    const head = len < 15 ? Buffer.from([type << 4 | len]) : Buffer.concat([Buffer.from([type << 4 | 15,0x12]),Buffer.alloc(4)]);
    if (len >= 15) head.writeUInt32BE(len,2);
    const data = Buffer.isBuffer(body) ? body : Buffer.concat(body.map(r => { const b = Buffer.alloc(2); b.writeUInt16BE(r); return b; }));
    offsets.push(size); parts.push(head,data); size += head.length + data.length;
  }
  const table = Buffer.alloc(offsets.length * 4); offsets.forEach((o,i) => table.writeUInt32BE(o,i * 4));
  const trailer = Buffer.alloc(32); trailer[6] = 4; trailer[7] = 2;
  trailer.writeBigUInt64BE(BigInt(objects.length),8); trailer.writeBigUInt64BE(0n,16); trailer.writeBigUInt64BE(BigInt(size),24);
  return Buffer.concat([...parts,table,trailer]);
}

// Safari's data layout and the Full-Disk-Access denial are macOS behaviour; Windows has no
// Safari, and its chmod cannot deny reads, so the whole scan/import test is skipped there.
test('Safari bookmarks and history are found and bookmarks import into a profile', { skip: process.platform === 'win32' }, async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),'nb-safari-'));
  t.after(() => fs.rm(tmp,{recursive:true,force:true}));
  const safari = browserRoots('darwin',tmp,{}).find(r => r.browser === 'Safari');
  assert.equal(safari.dir,path.join(tmp,'Library','Safari'));
  await fs.mkdir(safari.dir,{recursive:true});
  const leaf = (title,url) => ({WebBookmarkType:'WebBookmarkTypeLeaf',URLString:url,URIDictionary:{title}});
  const list = (Title,Children) => ({WebBookmarkType:'WebBookmarkTypeList',Title,Children});
  await fs.writeFile(path.join(safari.dir,'Bookmarks.plist'),bplist(list('',[
    {WebBookmarkType:'WebBookmarkTypeProxy',Title:'History'},
    list('BookmarksBar',[leaf('Пример','https://fixture.invalid/bar'),list('Work',[leaf('Docs','https://fixture.invalid/docs')])]),
    list('BookmarksMenu',[leaf('Menu','https://fixture.invalid/menu'),leaf('Local','file:///etc/hosts')]),
    list('com.apple.ReadingList',[leaf('Later','https://fixture.invalid/'+'later'.repeat(4))]),
  ])));
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(safari.dir,'History.db'));
  db.exec(`CREATE TABLE history_items (id INTEGER PRIMARY KEY, url TEXT NOT NULL UNIQUE, visit_count INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE history_visits (id INTEGER PRIMARY KEY, history_item INTEGER NOT NULL, visit_time REAL NOT NULL, title TEXT,
      load_successful BOOLEAN NOT NULL DEFAULT 1, redirect_destination INTEGER);
    INSERT INTO history_items VALUES (1,'https://fixture.invalid/seen',1);
    INSERT INTO history_visits VALUES (1,1,787000000.5,'Seen',1,NULL)`);
  db.close();
  const {sources,unavailable} = await findSources([safari]);
  assert.deepEqual(unavailable,[]);
  assert.equal(sources.length,1);
  assert.equal(sources[0].browser,'Safari');
  assert.deepEqual(Object.keys(sources[0].items).sort(),['bookmarks','history']);
  const base = path.join(tmp,'personal');
  const scope = {owner:'account/one'};
  const call = (action,args={}) => personalCommand({scope,base,current:()=>true,args,command:'personal_profiles_'+action,
    dialog:{showOpenDialog:async () => ({filePaths:[safari.dir]})}});
  const info = await call('choose_source');
  assert.equal(info.browser,'Safari');
  const profile = await call('import_source',{sourceId:info.id,selected:['bookmarks'],name:'From Safari'});
  assert.deepEqual(profile.imported,['bookmarks']);
  assert.deepEqual(profile.counts,{bookmarks:4});
  const {roots} = JSON.parse(await fs.readFile(path.join(ownerRoot(base,'account/one'),profile.id,'browser','Default','Bookmarks'),'utf8'));
  assert.deepEqual(roots.bookmark_bar.children.map(c => c.name),['Пример','Work']);
  assert.equal(roots.bookmark_bar.children[1].children[0].url,'https://fixture.invalid/docs');
  assert.deepEqual(roots.other.children.map(c => c.name),['Menu','Reading List']);
  assert.equal((await call('choose_source')).items.bookmarks.imported,true);
  // Without Full Disk Access macOS refuses to open the files; the scan asks for access instead of listing a broken source.
  const history = path.join(safari.dir, 'History.db');
  if (process.platform === 'win32') {
    // Windows chmod does not deny reads. Simulate macOS refusing this file only.
    const open = fs.open;
    t.mock.method(fs, 'open', async (file, ...args) => {
      if (file === history) throw Object.assign(new Error('Access denied'), {code: 'EPERM'});
      return open(file, ...args);
    });
  } else await fs.chmod(history, 0);
  assert.deepEqual(await findSources([safari]),{sources:[],unavailable:[],needsAccess:['Safari']});
  await assert.rejects(call('choose_source'),/Full Disk Access/);
});

test('an exported HTML bookmarks file becomes a personal profile',async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),'nb-html-'));
  t.after(() => fs.rm(tmp,{recursive:true,force:true}));
  const {fromHtml} = require('./personal-safari.cjs');
  // Chrome wraps everything in a root list and marks its bookmarks bar.
  const chrome = fromHtml(`<!DOCTYPE NETSCAPE-Bookmark-file-1><H1>Bookmarks</H1><DL><p>
    <DT><H3 ADD_DATE="1" PERSONAL_TOOLBAR_FOLDER="true">Bookmarks bar</H3><DL><p>
      <DT><A HREF="https://fixture.invalid/a?x=1&amp;y=2">A &amp; B &#1046;</A>
      <DT><H3>Deep</H3><DL><p><DT><A HREF="https://fixture.invalid/deep">Deep</A></DL><p>
    </DL><p>
    <DT><A HREF="javascript:alert(1)">Script</A>
    <DT><A HREF="https://fixture.invalid/loose">Loose</A>
  </DL><p>`);
  assert.equal(chrome.count,3);
  const bar = chrome.tree.roots.bookmark_bar.children;
  assert.deepEqual([bar[0].name,bar[0].url],['A & B Ж','https://fixture.invalid/a?x=1&y=2']);
  assert.equal(bar[1].children[0].url,'https://fixture.invalid/deep');
  assert.deepEqual(chrome.tree.roots.other.children.map(c => c.name),['Loose']);
  // Safari lists its top-level folders without a surrounding list.
  const file = path.join(tmp,'Safari Bookmarks.html');
  await fs.writeFile(file,`<!DOCTYPE NETSCAPE-Bookmark-file-1><H1>Bookmarks</H1>
    <DT><H3 FOLDED>Favorites</H3><DL><p><DT><A HREF="https://fixture.invalid/fav">Fav</A></DL><p>
    <DT><H3 id="com.apple.ReadingList" FOLDED>Reading List</H3><DL><p><DT><A HREF="https://fixture.invalid/later">Later</A></DL><p>`);
  const base = path.join(tmp,'personal'), scope = {owner:'account/one'};
  const call = (action,picked) => personalCommand({scope,base,current:()=>true,args:{},command:'personal_profiles_'+action,
    dialog:{showOpenDialog:async () => ({filePaths:[picked]})}});
  const profile = await call('import_bookmarks_file',file);
  assert.equal(profile.name,'Safari Bookmarks');
  assert.deepEqual(profile.counts,{bookmarks:2});
  assert.deepEqual(profile.imported,['bookmarks']);
  const {roots} = JSON.parse(await fs.readFile(path.join(ownerRoot(base,'account/one'),profile.id,'browser','Default','Bookmarks'),'utf8'));
  assert.deepEqual(roots.other.children.map(c => [c.name,c.children[0].url]),[['Favorites','https://fixture.invalid/fav'],['Reading List','https://fixture.invalid/later']]);
  await fs.writeFile(file,'<html>no links</html>');
  await assert.rejects(call('import_bookmarks_file',file),/No bookmarks/);
  assert.deepEqual((await fs.readdir(ownerRoot(base,'account/one'))).filter(n => n.startsWith('.bookmarks-')),[]);
});
