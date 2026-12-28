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

test('Safari bookmarks and history are found and bookmarks import into a profile',async t => {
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

// Encodes cookies like Safari's Cookies.binarycookies: big-endian page table, little-endian records.
function binaryCookies(cookies) {
  const records = cookies.map(c => {
    const strings = [c.domain,c.name,c.path,c.value].map(s => Buffer.from(s + '\0'));
    const record = Buffer.alloc(56 + strings.reduce((n,s) => n + s.length,0));
    record.writeUInt32LE(record.length,0);
    record.writeUInt32LE((c.secure ? 1 : 0) | (c.httpOnly ? 4 : 0),8);
    let at = 56;
    strings.forEach((s,i) => { record.writeUInt32LE(at,16 + i * 4); s.copy(record,at); at += s.length; });
    record.writeDoubleLE(c.expires,40); record.writeDoubleLE(c.created,48);
    return record;
  });
  const head = Buffer.alloc(8 + records.length * 4 + 4);
  head.writeUInt32BE(0x100,0); head.writeUInt32LE(records.length,4);
  let at = head.length;
  records.forEach((r,i) => { head.writeUInt32LE(at,8 + i * 4); at += r.length; });
  const page = Buffer.concat([head,...records]);
  const file = Buffer.alloc(12); file.write('cook'); file.writeUInt32BE(1,4); file.writeUInt32BE(page.length,8);
  return Buffer.concat([file,page,Buffer.from('0000000007172005000000004b','hex')]);
}

test('Safari 17+ profiles and their cookies import into a Chromium cookie store',async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),'nb-safari-cookies-'));
  t.after(() => fs.rm(tmp,{recursive:true,force:true}));
  const safari = browserRoots('darwin',tmp,{}).find(r => r.browser === 'Safari');
  const data = path.join(tmp,'Library','Containers','com.apple.Safari','Data','Library');
  const { DatabaseSync } = require('node:sqlite');
  const historyDb = dir => {
    const db = new DatabaseSync(path.join(dir,'History.db'));
    db.exec(`CREATE TABLE history_items (id INTEGER PRIMARY KEY, url TEXT NOT NULL UNIQUE, visit_count INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE history_visits (id INTEGER PRIMARY KEY, history_item INTEGER NOT NULL, visit_time REAL NOT NULL, title TEXT,
        load_successful BOOLEAN NOT NULL DEFAULT 1, redirect_destination INTEGER);
      INSERT INTO history_items VALUES (1,'https://fixture.invalid/seen',1);
      INSERT INTO history_visits VALUES (1,1,787000000.5,'Seen',1,NULL)`);
    db.close();
  };
  const now = Date.now() / 1000 - 978307200, later = now + 86400 * 30;
  const jar = (...names) => binaryCookies(names.map(([domain,name,extra]) => ({domain,name,path:'/',value:'v-' + name,expires:later,created:now - 60,...extra})));
  await fs.mkdir(safari.dir,{recursive:true});
  historyDb(safari.dir);
  await fs.mkdir(path.join(data,'Cookies'),{recursive:true});
  await fs.writeFile(path.join(data,'Cookies','Cookies.binarycookies'),jar(
    ['.fixture.invalid','session',{secure:true,httpOnly:true}],
    ['fixture.invalid','__Host-id',{secure:true}],
    ['.fixture.invalid','__Secure-insecure'],             // Chromium would reject it.
    ['.fixture.invalid','gone',{expires:now - 10}]));     // Already expired.
  // Safari 17–26 file history under external_uuid, Safari 27 under server_id; cookies always under external_uuid.
  const work = 'AAAAAAAA-1111-4222-8333-444444444444', travel = 'BBBBBBBB-1111-4222-8333-444444444444', server = 'CCCCCCCC-1111-4222-8333-444444444444';
  await fs.mkdir(path.join(data,'Safari','Profiles',work),{recursive:true}); historyDb(path.join(data,'Safari','Profiles',work));
  await fs.mkdir(path.join(data,'Safari','Profiles',server),{recursive:true}); historyDb(path.join(data,'Safari','Profiles',server));
  for (const [id,name] of [[work,'work'],[travel,'travel']]) {
    const dir = path.join(data,'WebKit','WebsiteDataStore',id.toLowerCase(),'Cookies');
    await fs.mkdir(dir,{recursive:true});
    await fs.writeFile(path.join(dir,'Cookies.binarycookies'),jar(['.' + name + '.invalid','sid']));
  }
  const tabs = new DatabaseSync(path.join(data,'Safari','SafariTabs.db'));
  tabs.exec(`CREATE TABLE bookmarks (id INTEGER PRIMARY KEY, parent INTEGER, type INTEGER, subtype INTEGER, title TEXT, external_uuid TEXT, server_id TEXT);
    INSERT INTO bookmarks VALUES (1,0,1,2,'','DefaultProfile','DefaultProfile'),(2,0,1,2,'Work','${work}',NULL),
      (3,0,1,2,'Travel','${travel}','${server}'),(4,0,1,0,'Tab','${server}',NULL)`);
  tabs.close();

  const {sources,unavailable,needsAccess} = await findSources([safari]);
  assert.deepEqual([unavailable,needsAccess],[[],[]]);
  assert.deepEqual(sources.map(s => [s.name,Object.keys(s.items).sort()]),
    [['Default profile',['cookies','history']],['Work',['cookies','history']],['Travel',['cookies','history']]]);
  assert.equal(sources[2].dir,await fs.realpath(path.join(data,'Safari','Profiles',server)));

  const base = path.join(tmp,'personal');
  const scope = {owner:'account/one'};
  let picked;
  const call = (action,args={}) => personalCommand({scope,base,current:()=>true,args,command:'personal_profiles_'+action,
    dialog:{showOpenDialog:async () => ({filePaths:[picked]})}});
  const choose = dir => { picked = dir; return call('choose_source'); };
  const cookieRows = async (id,file = path.join(ownerRoot(base,'account/one'),id,'browser','Default','Cookies')) => {
    const db = new DatabaseSync(file,{readOnly:true});
    try {
      return {version:db.prepare("SELECT value FROM meta WHERE key='version'").get().value,
        rows:db.prepare('SELECT host_key,name,value,encrypted_value,is_secure,is_httponly,samesite,source_scheme,source_port FROM cookies ORDER BY name').all()};
    } finally { db.close(); }
  };
  const mainSource = await choose(safari.dir);
  assert.equal(mainSource.browser,'Safari');
  const main = await call('import_source',{sourceId:mainSource.id,selected:['cookies'],name:'Safari sessions'});
  assert.deepEqual(main.counts,{cookies:2});
  const {version,rows} = await cookieRows(main.id);
  assert.equal(version,'23');
  assert.deepEqual(rows.map(r => ({...r,encrypted_value:r.encrypted_value.length})),[
    {host_key:'fixture.invalid',name:'__Host-id',value:'v-__Host-id',encrypted_value:0,is_secure:1,is_httponly:0,samesite:-1,source_scheme:0,source_port:-1},
    {host_key:'.fixture.invalid',name:'session',value:'v-session',encrypted_value:0,is_secure:1,is_httponly:1,samesite:-1,source_scheme:0,source_port:-1}]);
  const travelSource = await choose(sources[2].dir);
  const travelProfile = await call('import_source',{sourceId:travelSource.id,selected:['cookies','history'],name:'Travel'});
  assert.deepEqual(travelProfile.counts,{cookies:1,history:1});
  assert.deepEqual((await cookieRows(travelProfile.id)).rows.map(r => r.host_key),['.travel.invalid']);
  assert.equal((await choose(sources[2].dir)).items.cookies.imported,true);
  // The encrypted archive carries the sessions and restores them.
  const restored = await importProfile(ownerRoot(base,'account/two'),path.join(ownerRoot(base,'account/one'),main.id,'browser','Default'),'Copy',['cookies']);
  assert.deepEqual(restored.imported,['cookies']);
  const broken = path.join(data,'Cookies','Cookies.binarycookies');
  await fs.writeFile(broken,'cook-not-really');
  assert.deepEqual((await findSources([safari])).sources[0].items.cookies,{busy:false,unreadable:true});
});

test('password exports are recognised and counted without being kept',() => {
  const {countPasswords} = require('./personal-profiles.cjs');
  assert.equal(countPasswords('\uFEFFTitle,URL,Username,Password,Notes,OTPAuth\r\n'
    + 'a,https://a.invalid/,me,"p,""1""",,\r\n'
    + 'b,https://b.invalid/,me,"multi\nline",,\r\n'
    + 'empty,https://c.invalid/,me,,,\n'),2);
  assert.equal(countPasswords('name,url,username,password,note\nx,https://x.invalid,u,p,'),1);
  assert.throws(() => countPasswords('Title,Date\nx,y'),/not a password export/);
});

test('Safari open tabs come from SafariTabs.db per profile and skip private and closed windows',async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),'nb-safari-tabs-'));
  t.after(() => fs.rm(tmp,{recursive:true,force:true}));
  const { DatabaseSync } = require('node:sqlite');
  const {readTabs} = require('./personal-profiles.cjs');
  const work = 'AAAAAAAA-1111-4222-8333-444444444444';
  async function fixture(name,profiles) {
    const safari = browserRoots('darwin',path.join(tmp,name),{}).find(r => r.browser === 'Safari');
    const data = path.join(tmp,name,'Library','Containers','com.apple.Safari','Data','Library');
    await fs.mkdir(safari.dir,{recursive:true});
    await fs.mkdir(path.join(data,'Safari','Profiles',work),{recursive:true});
    for (const dir of profiles ? [safari.dir,path.join(data,'Safari','Profiles',work)] : [safari.dir]) {
      const history = new DatabaseSync(path.join(dir,'History.db'));
      history.exec(`CREATE TABLE history_items (id INTEGER PRIMARY KEY, url TEXT NOT NULL UNIQUE);
        CREATE TABLE history_visits (id INTEGER PRIMARY KEY, history_item INTEGER NOT NULL, visit_time REAL NOT NULL, title TEXT,
          load_successful BOOLEAN NOT NULL DEFAULT 1, redirect_destination INTEGER)`);
      history.close();
    }
    const db = new DatabaseSync(path.join(data,'Safari','SafariTabs.db'));
    const tab = (id,parent,url,order,deleted = 0) => `(${id},${parent},0,0,'t',${url ? `'${url}'` : 'NULL'},${order},${deleted},NULL)`;
    db.exec(`CREATE TABLE bookmarks (id INTEGER PRIMARY KEY, parent INTEGER, type INTEGER, subtype INTEGER, title TEXT, url TEXT, order_index INTEGER, deleted INTEGER DEFAULT 0, external_uuid TEXT);
      CREATE TABLE windows (id INTEGER PRIMARY KEY, active_tab_group_id INTEGER, date_closed REAL, local_tab_group_id INTEGER, private_tab_group_id INTEGER${profiles ? ', active_profile_id INTEGER' : ''});
      INSERT INTO bookmarks VALUES (1,0,1,0,'pinned',NULL,0,0,NULL),(38,0,1,2,'',NULL,0,0,'DefaultProfile'),(39,0,1,2,'Work',NULL,1,0,'${work}'),
        (10,NULL,1,0,'Local',NULL,0,0,NULL),(11,NULL,1,0,'Private',NULL,0,0,NULL),(12,NULL,1,0,'Local',NULL,0,0,NULL),(13,NULL,1,0,'Local',NULL,0,0,NULL),
        ${[tab(100,1,'https://pinned.invalid/',0),tab(101,10,'https://second.invalid/',1),tab(102,10,'https://first.invalid/',0),tab(103,10,'',2),
          tab(104,10,'https://deleted.invalid/',3,1),tab(105,10,'file:///etc/hosts',4),tab(106,11,'https://private.invalid/',0),
          tab(107,12,'https://closed.invalid/',0),tab(108,13,'https://work.invalid/',0)].join(',')};
      INSERT INTO windows VALUES (1,10,NULL,10,11${profiles ? ',38' : ''}),(2,12,800000000,12,NULL${profiles ? ',38' : ''})${profiles ? ',(3,13,NULL,13,NULL,39)' : ''}`);
    db.close();
    return safari;
  }
  const modern = await fixture('safari17',true);
  const {sources} = await findSources([modern]);
  assert.deepEqual(sources.map(s => [s.name,Object.keys(s.items)]),[['Default profile',['tabs']],['Work',['tabs']]]);
  const base = path.join(tmp,'personal'), scope = {owner:'account/one'};
  let picked;
  const call = (action,args={}) => personalCommand({scope,base,current:()=>true,args,command:'personal_profiles_'+action,
    dialog:{showOpenDialog:async () => ({filePaths:[picked]})}});
  const tabsOf = async dir => {
    picked = dir;
    const source = await call('choose_source');
    const profile = await call('import_source',{sourceId:source.id,selected:['tabs'],name:path.basename(dir)});
    return readTabs(path.join(ownerRoot(base,'account/one'),profile.id,'browser','Default'));
  };
  assert.deepEqual(await tabsOf(modern.dir),['https://pinned.invalid/','https://first.invalid/','https://second.invalid/']);
  assert.deepEqual(await tabsOf(sources[1].dir),['https://work.invalid/']);
  // Safari 15–16: no profiles, every open window belongs to the one profile.
  const legacy = await fixture('safari15',false);
  assert.deepEqual(await tabsOf(legacy.dir),['https://pinned.invalid/','https://first.invalid/','https://second.invalid/']);
});

test('imports get distinct names and profiles can be renamed within their account',async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),'nb-names-'));
  t.after(() => fs.rm(tmp,{recursive:true,force:true}));
  const source = path.join(tmp,'Chrome','Default');
  await fs.mkdir(source,{recursive:true});
  await fs.writeFile(path.join(source,'Bookmarks'),JSON.stringify({roots:{bookmark_bar:{type:'folder',children:[{type:'url',url:'https://fixture.invalid/'}]}}}));
  const base = path.join(tmp,'personal');
  const call = (owner,action,args={}) => personalCommand({scope:{owner:'account/'+owner},base,current:()=>true,args,command:'personal_profiles_'+action,dialog:{}});
  const root = ownerRoot(base,'account/one');
  const first = await importProfile(root,source,'  Work  ',['bookmarks']);
  const second = await importProfile(root,source,'work',['bookmarks']);
  const third = await importProfile(root,source,'Work',['bookmarks']);
  assert.deepEqual([first.name,second.name,third.name],['Work','work (2)','Work (3)']);
  const long = await importProfile(root,source,'x'.repeat(80),['bookmarks']);
  assert.equal((await importProfile(root,source,'x'.repeat(80),['bookmarks'])).name,'x'.repeat(76) + ' (2)');
  assert.equal(long.name.length,80);
  // Another account keeps its own namespace.
  assert.equal((await importProfile(ownerRoot(base,'account/two'),source,'Work',['bookmarks'])).name,'Work');

  const renamed = await call('one','rename',{id:second.id,name:' Personal '});
  assert.equal(renamed.name,'Personal');
  assert.equal(JSON.parse(await fs.readFile(path.join(root,second.id,'profile.json'),'utf8')).name,'Personal');
  assert.ok(renamed.backup?.archivePath);
  await assert.rejects(call('one','rename',{id:second.id,name:'WORK'}),/already has this name/);
  await assert.rejects(call('one','rename',{id:second.id,name:'   '}),/Choose a profile name/);
  await assert.rejects(call('one','rename',{id:second.id,name:'a\nb'}),/Choose a profile name/);
  assert.equal((await call('one','rename',{id:second.id,name:'Personal'})).name,'Personal');
  // A profile of another account, or one deleted on disk, cannot be renamed.
  await assert.rejects(call('two','rename',{id:second.id,name:'Mine'}),/not found/);
  await fs.rm(path.join(root,third.id),{recursive:true});
  await assert.rejects(call('one','rename',{id:third.id,name:'Gone'}),/not found/);
  await assert.rejects(call('one','reveal',{id:third.id,file:'archive'}),/not found/);
});

test('profiles imported before counts were recorded get counts and a date when listed',async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),'nb-backfill-'));
  t.after(() => fs.rm(tmp,{recursive:true,force:true}));
  const source = path.join(tmp,'Chrome','Default');
  await fs.mkdir(source,{recursive:true});
  await fs.writeFile(path.join(source,'Bookmarks'),JSON.stringify({roots:{bookmark_bar:{type:'folder',children:[
    {type:'url',url:'https://fixture.invalid/1'},{type:'url',url:'https://fixture.invalid/2'}]}}}));
  const base = path.join(tmp,'personal'), root = ownerRoot(base,'account/one');
  const fresh = await importProfile(root,source,'Fresh',['bookmarks']);
  assert.deepEqual(fresh.counts,{bookmarks:2});
  assert.ok(Date.parse(fresh.importedAt) && fresh.backedUpAt);
  const file = path.join(root,fresh.id,'profile.json');
  const {counts,importedAt,backedUpAt,...legacy} = JSON.parse(await fs.readFile(file,'utf8'));
  await fs.writeFile(file,JSON.stringify(legacy));
  const call = action => personalCommand({scope:{owner:'account/one'},base,current:()=>true,args:{},command:'personal_profiles_'+action,dialog:{}});
  const [listed] = await call('list');
  assert.deepEqual(listed.counts,{bookmarks:2});
  assert.ok(Date.parse(listed.importedAt));
  assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')).counts,{bookmarks:2});
});

test('a profile and its archive move to the Trash, but not while its browser is open',async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),'nb-delete-'));
  t.after(() => fs.rm(tmp,{recursive:true,force:true}));
  const source = path.join(tmp,'Chrome','Default');
  await fs.mkdir(source,{recursive:true});
  await fs.writeFile(path.join(source,'Bookmarks'),JSON.stringify({roots:{bookmark_bar:{type:'folder',children:[{type:'url',url:'https://fixture.invalid/'}]}}}));
  const base = path.join(tmp,'personal'), root = ownerRoot(base,'account/one');
  const trashed = [];
  const call = (action,args={}) => personalCommand({scope:{owner:'account/one'},base,current:()=>true,args,command:'personal_profiles_'+action,dialog:{},
    shell:{trashItem:async dir => { trashed.push(dir); await fs.rm(dir,{recursive:true}); }}});
  const first = await importProfile(root,source,'First',['bookmarks']);
  const second = await importProfile(root,source,'Second',['bookmarks']);
  assert.ok(second.backup.archivePath.startsWith(path.join(root,second.id) + path.sep));
  // An open browser holds SingletonLock pointing at its own process.
  const browser = path.join(root,second.id,'browser');
  await fs.mkdir(browser,{recursive:true});
  await fs.symlink(os.hostname() + '-' + process.pid,path.join(browser,'SingletonLock'));
  await assert.rejects(call('delete',{id:second.id}),/Close the browser window/);
  await fs.unlink(path.join(browser,'SingletonLock'));
  await fs.symlink(os.hostname() + '-999999999',path.join(browser,'SingletonLock')); // Left by a crash.
  assert.equal(await call('delete',{id:second.id}),true);
  assert.deepEqual(trashed,[path.join(root,second.id)]);
  await assert.rejects(fs.stat(second.backup.archivePath),{code:'ENOENT'});
  await fs.stat(first.backup.keyPath); // The account's key stays for the other profiles.
  assert.deepEqual((await call('list')).map(p => p.name),['First']);
  await assert.rejects(call('delete',{id:second.id}),/not found/);
});

test('a personal profile opens in Processes as a ClawBrowser profile seeded with the imported data',async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),'nb-process-'));
  t.after(() => fs.rm(tmp,{recursive:true,force:true}));
  const {processDataDir} = require('./personal-process.cjs');
  const source = path.join(tmp,'Chrome','Default');
  await fs.mkdir(source,{recursive:true});
  await fs.writeFile(path.join(source,'Bookmarks'),JSON.stringify({roots:{bookmark_bar:{type:'folder',children:[{type:'url',url:'https://fixture.invalid/'}]}}}));
  const base = path.join(tmp,'personal'), root = ownerRoot(base,'account/one'), runtimeRoot = path.join(tmp,'runtime');
  const call = (action,args={}) => personalCommand({scope:{owner:'account/one'},base,runtimeRoot,current:()=>true,args,command:'personal_profiles_'+action,dialog:{}});
  const nextctlCreates = async name => { await fs.mkdir(path.join(runtimeRoot,'profiles','profiles'),{recursive:true}); await fs.writeFile(path.join(runtimeRoot,'profiles','profiles',name + '.json'),'{}'); };
  const profile = await importProfile(root,source,'Safari · Основной профиль',['bookmarks']);
  // Chrome rewrites the profile once it is opened there; the seed comes from the archive instead.
  await fs.writeFile(path.join(root,profile.id,'browser','Default','Bookmarks'),'changed by Chrome');
  await nextctlCreates('Safari'); // Taken by another profile.
  const prepared = await call('process_prepare',{id:profile.id});
  assert.deepEqual(prepared,{name:'Safari-2',existing:false});
  await assert.rejects(call('process_link',{id:profile.id,process:'Safari-2'}),/was not created/);
  await nextctlCreates('Safari-2');
  const linked = await call('process_link',{id:profile.id,process:'Safari-2'});
  assert.equal(linked.process,'Safari-2');
  const data = processDataDir(runtimeRoot,'Safari-2');
  assert.equal(path.basename(data),'id_' + Buffer.from('Safari-2').toString('hex'));
  const bookmarks = JSON.parse(await fs.readFile(path.join(data,'Default','Bookmarks'),'utf8'));
  assert.equal(bookmarks.roots.bookmark_bar.children[0].url,'https://fixture.invalid/');
  assert.deepEqual(await call('process_prepare',{id:profile.id}),{name:'Safari-2',existing:true});
  // A ClawBrowser profile that has run keeps its own data.
  await fs.writeFile(path.join(data,'Default','Bookmarks'),'used');
  await call('process_link',{id:profile.id,process:'Safari-2'});
  assert.equal(await fs.readFile(path.join(data,'Default','Bookmarks'),'utf8'),'used');
  await assert.rejects(call('process_link',{id:profile.id,process:'../evil'}),/was not created/);
});
