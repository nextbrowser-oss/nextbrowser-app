const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const { entry, preferences, bounded, discover, invokeTool } = require('./webmcp.cjs');
const { createStore, parsePackage, metadata, STATE_BYTES, LOCAL_HOME } = require('./store.cjs');

// This origin is served entirely by the guest's in-memory Electron session.
const origin = 'https://mini-app.invalid';
const stateURL = origin + '/state';
const contextURL = origin + '/context';
const syncURL = origin + '/sync';
const { createRecordSync, syncNamespace, clearSyncCache } = require('./sync.cjs');
const musicURL = origin + '/music';
const swipeforgeURL = origin + '/swipeforge';
const { createMusicPlayer } = require('./music-player.cjs');
const { createSwipeForge } = require('./swipeforge.cjs');
const csp = "sandbox allow-scripts allow-same-origin allow-forms; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; frame-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'";
// The official SwipeForge app also plays its creations, streamed by the host from its own origin.
const swipeforgeMediaURL = swipeforgeURL + '/media/';
const swipeforgeCsp = csp.replace("img-src data:;", "img-src data: 'self'; media-src 'self';");
const json = (data, status = 200, headers = {}) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
function pageOf(items, requestedOffset) {
  const offset = requestedOffset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0) throw Error('Invalid discovery offset.');
  let size = 0;
  const page = [];
  for (const item of items.slice(offset)) {
    const length = JSON.stringify(item).length;
    if (page.length && size + length > 5500) break;
    page.push(item);
    size += length;
  }
  const next = offset + page.length;
  return { page, next_offset: next < items.length ? next : undefined };
}
async function readStateRequest(request) {
  const reader = request.body?.getReader();
  if (!reader) throw Error('Missing body.');
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > STATE_BYTES + 128) { await reader.cancel(); throw Error('State too large.'); }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function createHost({ root, localHome, session, dialog, WebContentsView, BrowserWindow, libraryChanged, onInstalled, safeStorage, openExternal, focusApp, catalogRequest, syncRequest, profilePublisher, workspaceApps }) {
  const { catalog, catalogIds, catalogEntry } = require('./catalog.cjs');
  const store = createStore(root, id => parsePackage(catalog(id)), onInstalled, localHome);
  const sync = createRecordSync(path.join(root, 'sync'), syncRequest);
  const bindings = new Map();
  const pendingPanels = new Map();
  const scopes = new Map();
  const sessionBindings = new WeakMap();
  const guestSessions = new WeakSet();
  const music = createMusicPlayer({ session, BrowserWindow, dialog, guestSessions, store, browserRoot: path.join(root,'music-browsers') });
  const officialPlayer = parsePackage(catalog('music-player'));
  const officialBoard = parsePackage(catalog('kanban'));
  // Empty SSE messages only invalidate the guest's copy. The usual /state
  // read still checks the installation and permission on every refresh.
  const invalidate = new TextEncoder().encode('data:\n\n');
  function boardEvents(binding) {
    const streams = binding.boardStreams ??= new Set();
    let stream;
    return new Response(new ReadableStream({
      start(controller) {
        stream = controller;
        streams.add(stream);
        stream.enqueue(invalidate); // Catch writes between the first read and (re)connection.
      },
      cancel() { streams.delete(stream); },
    }), { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' } });
  }
  function revokePartition(partition) {
    const streams = bindings.get(partition)?.boardStreams;
    bindings.delete(partition);
    if (streams) {
      for (const stream of streams) stream.close();
      streams.clear();
    }
  }
  function saveState(owner, id, generation, revision, value) {
    const saved = store.save(owner, id, generation, revision, value);
    if (saved && id === 'kanban') {
      for (const binding of bindings.values()) {
        if (!binding.boardStreams || binding.owner !== owner || binding.generation !== generation ||
            scopes.get(binding.shellId)?.owner !== owner) continue;
        for (const stream of binding.boardStreams) if (stream.desiredSize > 0) stream.enqueue(invalidate);
      }
      for (const scope of scopes.values()) {
        if (scope.owner === owner && !scope.window.isDestroyed()) scope.window.webContents.send('mini-apps:kanban-changed');
      }
    }
    return saved;
  }
  // Only the bundled package reaches the SwipeForge bridge; its tokens stay in this process.
  const swipeforge = createSwipeForge({ root: path.join(root, 'swipeforge'), safeStorage, openExternal, onConnected: focusApp, profilePublisher });
  const officialSwipeForge = parsePackage(catalog('swipeforge'));
  function prepare(window, owner, id, blockId, surface, popover = false) {
    if (typeof popover !== 'boolean' || (popover && !blockId)) throw Error('Invalid widget view.');
    const { generation, pkg, placements } = store.read(owner, id);
    if (owner === LOCAL_HOME && !isDeepStrictEqual(pkg, officialBoard)) throw Error('Invalid local board.');
    if ((blockId !== undefined || surface !== undefined) && (!pkg.widgets?.some(b => b.id === blockId && b.surfaces.includes(surface)) ||
        !placements?.[surface + '/' + blockId])) throw Error('Enable this widget on the selected surface first.');
    const shellId = window.webContents.id;
    for (const [partition, b] of bindings) {
      if (b.shellId === shellId && b.owner === owner && b.id === id && b.generation === generation && (pkg.apiVersion !== 3 || b.workspaceId === scopes.get(shellId)?.workspaceId) && b.blockId === blockId && b.surface === surface && b.popover === popover) return { partition, src: entry };
    }
    const partition = 'mini-app-' + randomUUID();
    createPartition(partition, { shellId, owner, id, generation, workspaceId: scopes.get(shellId)?.workspaceId, blockId, surface, popover, music: id === 'music-player' && isDeepStrictEqual(pkg, officialPlayer),
      swipeforge: id === 'swipeforge' && isDeepStrictEqual(pkg, officialSwipeForge) }, () => store.read(owner, id),
      (revision, value) => saveState(owner, id, generation, revision, value));
    return { partition, src: entry };
  }
  function createPartition(partition, binding, read, save) {
    const isolated = session.fromPartition(partition, { cache: false });
    guestSessions.add(isolated);
    bindings.set(partition, binding);
    sessionBindings.set(isolated, binding);
    isolated.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
    isolated.setPermissionCheckHandler(() => false);
    isolated.setDevicePermissionHandler(() => false);
    isolated.on('will-download', event => event.preventDefault());
    isolated.webRequest.onBeforeRequest((details, done) => {
      done({ cancel: !bindings.has(partition) || !([entry,stateURL,contextURL,syncURL,musicURL,swipeforgeURL].includes(details.url) ||
        (binding.swipeforge && details.url.startsWith(swipeforgeMediaURL))) });
    });
    isolated.protocol.handle('https', async request => {
      if (!bindings.has(partition)) return json(null, 410);
      try {
        const record = read();
        if (record.generation !== binding.generation) return json(null, 410);
        if (request.url === contextURL && request.method === 'GET') return json({ blockId: binding.blockId ?? null, surface: binding.surface ?? null, ...(binding.popover ? {view:'popover'} : {}) });
        if (request.url === contextURL && request.method === 'POST' && binding.popover) {
          const { height } = await readStateRequest(request);
          const scope = scopes.get(binding.shellId);
          if (!Number.isSafeInteger(height) || height < 1 || height > 4096) return json(null, 400);
          if (binding.validation) return json(null);
          if (!bindings.has(partition) || !scope || scope.owner !== binding.owner || scope.window.isDestroyed()) return json(null, 410);
          const boundedHeight = Math.max(64, Math.min(360, height));
          if (boundedHeight !== binding.height) {
            binding.height = boundedHeight;
            scope.window.webContents.send('mini-apps:popover-size', { partition, height: boundedHeight });
          }
          return json(null);
        }
        if (request.url === syncURL && request.method === 'POST') {
          const scope = scopes.get(binding.shellId);
          const active = () => bindings.get(partition) === binding && scopes.get(binding.shellId) === scope &&
            scope?.owner === binding.owner && scope?.workspaceId === binding.workspaceId && !binding.validation && store.read(binding.owner, binding.id).generation === binding.generation;
          if (record.pkg.apiVersion !== 3 || !binding.owner?.startsWith('account/') || !scope || !active()) return json(null, 403);
          const input = await readStateRequest(request);
          const context = { owner: binding.owner, space: syncNamespace(record), provider: record.pkg.syncProvider, appId: record.pkg.id, publication: record.sourcePublication };
          try { const value = await sync(context, input, active); return active() ? json(value) : json(null, 410); }
          catch (error) { if (error.retryAfter) return json({ error: 'Sync paused', retryAfter: error.retryAfter }, error.status, { 'Retry-After': String(error.retryAfter) }); return json({ error: 'Sync action failed. Check the connection and read the current record before retrying.' }, 409); }
        }
        if (request.url === musicURL && request.method === 'POST') {
          if (!binding.music || scopes.get(binding.shellId)?.owner !== binding.owner) return json(null, 403);
          const payload = await readStateRequest(request);
          if (!bindings.has(partition) || scopes.get(binding.shellId)?.owner !== binding.owner) return json(null, 410);
          const active = () => bindings.has(partition) && scopes.get(binding.shellId)?.owner === binding.owner;
          try { return json(await music.action(binding, payload, active)); }
          catch (e) { return json({ error: e.message }, 400); }
        }
        if (request.url === swipeforgeURL && request.method === 'POST') {
          if (!binding.swipeforge || scopes.get(binding.shellId)?.owner !== binding.owner) return json(null, 403);
          const payload = await readStateRequest(request);
          const active = () => bindings.has(partition) && scopes.get(binding.shellId)?.owner === binding.owner;
          if (!active()) return json(null, 410);
          try { return json(await swipeforge.action(binding, payload, active, scopes.get(binding.shellId))); }
          catch (e) { return json({ error: e.message }, 400); }
        }
        if (request.url.startsWith(swipeforgeMediaURL) && request.method === 'GET') {
          if (!binding.swipeforge || scopes.get(binding.shellId)?.owner !== binding.owner) return json(null, 403);
          return await swipeforge.media(binding, request.url.slice(swipeforgeMediaURL.length), request.headers.get('range'));
        }
        if (request.url === entry && request.method === 'GET') {
          return new Response(record.pkg.html, { headers: { 'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': binding.swipeforge ? swipeforgeCsp : csp, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer', 'X-DNS-Prefetch-Control': 'off' } });
        }
        if (request.url !== stateURL || !record.pkg.permissions.includes('storage')) return json(null, 403);
        if (request.method === 'GET' && request.headers.get('accept') === 'text/event-stream') {
          if (binding.id !== 'kanban' || scopes.get(binding.shellId)?.owner !== binding.owner ||
              !isDeepStrictEqual(record.pkg, officialBoard)) return json(null, 403);
          return boardEvents(binding);
        }
        if (request.method === 'GET') return json({ revision: record.revision, value: record.value });
        if (request.method !== 'PUT') return json(null, 405);
        const { revision, value } = await readStateRequest(request);
        if (!Number.isSafeInteger(revision) || revision < 0 || value === undefined) return json(null, 400);
        if (!bindings.has(partition)) return json(null, 410);
        return save(revision, value) ? json({ revision: revision + 1 }) : json(null, 409);
      } catch { return json(null, 400); }
    });
    return isolated;
  }
  function guardGuest(guest) {
    guest.setWindowOpenHandler(() => ({ action: 'deny' }));
    guest.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    guest.on('will-frame-navigate', event => { if (!event.isMainFrame || event.url !== entry) event.preventDefault(); });
    guest.on('will-attach-webview', event => event.preventDefault());
  }
  async function validateView(pkg, viewContext) {
    const partition = 'mini-app-check-' + randomUUID();
    const mock = { pkg, revision: 0, value: null };
    const isolated = createPartition(partition, { ...viewContext, validation: true }, () => mock, (revision, value) => {
      if (revision !== mock.revision) return false;
      mock.revision++; mock.value = value;
      return true;
    });
    const view = new WebContentsView({ webPreferences: { ...preferences, session: isolated } });
    const guest = view.webContents;
    try {
      guardGuest(guest);
      await bounded(guest.loadURL(entry), 8000);
      await discover(guest, pkg.tools, () => !guest.isDestroyed());
    } finally {
      bindings.delete(partition);
      if (!guest.isDestroyed()) guest.close();
      isolated.protocol.unhandle('https');
      await isolated.clearStorageData();
    }
  }
  async function validateInstallation(pkg) {
    await validateView(pkg, {});
    for (const widget of pkg.widgets ?? []) {
      for (const surface of widget.surfaces) {
        for (const popover of [false, true]) {
          try { await validateView(pkg, { blockId: widget.id, surface, popover }); }
          catch (error) { throw Error(`${widget.name} (${surface} ${popover ? 'popover' : 'tile'}): ${error.message}`); }
        }
      }
    }
  }
  function guardWindow(window) {
    const contents = window.webContents;
    const shellId = contents.id;
    const revoke = () => {
      music.closeForShell(shellId);
      scopes.delete(shellId);
      for (const [key, item] of bindings) if (item.shellId === shellId) revokePartition(key);
    };
    contents.once('destroyed', revoke);
    contents.on('did-navigate', revoke);
    contents.on('render-process-gone', revoke);
    contents.on('will-attach-webview', (event, prefs, params) => {
      if (!params.partition?.startsWith('mini-app-') && !params.src?.startsWith(origin)) return;
      if (bindings.get(params.partition)?.shellId !== shellId || params.src !== entry) { event.preventDefault(); return; }
      delete prefs.preload;
      Object.assign(prefs, preferences);
    });
    contents.on('did-attach-webview', (_event, guest) => {
      if (!guestSessions.has(guest.session)) return;
      guardGuest(guest);
      const binding = sessionBindings.get(guest.session);
      binding.guest = guest;
      binding.height = undefined;
      binding.instance = randomUUID();
      guest.on('did-navigate', () => { binding.instance = randomUUID(); });
      guest.once('destroyed', () => { if (binding.guest === guest) binding.guest = undefined; });
    });
  }
  // The renderer sends the active workspace's browser profiles with the scope;
  // the SwipeForge app may publish through them and through nothing else.
  function scopeProfiles(list) {
    if (!Array.isArray(list)) return [];
    return list.slice(0, 200).filter(p => p && typeof p.name === 'string' && /^[^\0\r\n/\\]{1,128}$/.test(p.name) && ['clawbrowser', 'dasbrowser', 'camoufox'].includes(p.runtime))
      .map(p => ({ name: p.name, runtime: p.runtime, label: typeof p.label === 'string' && p.label.trim() ? p.label.trim().slice(0, 80) : p.name }));
  }
  function setScope(window, owner, workspaceId, profiles) {
    const shellId = window.webContents.id;
    const previous = scopes.get(shellId);
    if (owner === LOCAL_HOME) {
      if (!localHome || workspaceId !== undefined) throw Error('Invalid local context.');
      profiles = [];
    }
    if (previous && previous.owner === owner && previous.workspaceId === workspaceId) { previous.profiles = scopeProfiles(profiles); return; }
    scopes.delete(shellId);
    if (previous?.owner !== owner) {
      music.closeForShell(shellId);
      for (const [key, item] of bindings) if (item.shellId === shellId && item.owner !== owner) revokePartition(key);
    }
    if (owner === LOCAL_HOME || (typeof owner === 'string' && owner && typeof workspaceId === 'string' && workspaceId)) {
      scopes.set(shellId, { owner, workspaceId, window, shellId, profiles: scopeProfiles(profiles) });
      if (owner !== LOCAL_HOME && store.ensureDefaultBoard(owner)) libraryChanged();
    }
  }
  function agentScope(sender, workspaceId) {
    const scope = scopes.get(sender?.id);
    return scope && scope.owner !== LOCAL_HOME && scope.workspaceId === workspaceId ? scope : undefined;
  }
  function installedApps(scope) {
    if (scopes.get(scope.shellId) !== scope) throw Error('The account or workspace changed. Start a new agent turn.');
    return store.list(scope.owner).filter(app => app.apiVersion === 2 || app.apiVersion === 3);
  }
  async function agentTool(scope, name, args, authorized, conversationId) {
    const alive = () => authorized() && scopes.get(scope.shellId) === scope;
    if (!alive()) throw Error('The account or workspace changed. Start a new agent turn.');
    const installed = installedApps(scope);
    if (name === 'list_apps') {
      const entries = installed.map(({ id, name, description, version, skill, widgets, placements }) => ({
        id, name, description, version, skill,
        widgets: (widgets ?? []).map(block => ({ id: block.id, name: block.name,
          enabled_on: block.surfaces.filter(surface => placements[surface + '/' + block.id]) })),
      }));
      const { page: apps, next_offset } = pageOf(entries, args.offset);
      return { apps, next_offset };
    }
    const app = installed.find(a => a.id === args.app_id);
    if (!app) throw Error('This mini app is not installed for the current account.');
    if (name === 'open_app') {
      const { placement } = args;
      if (placement !== undefined && !['left', 'right', 'top', 'bottom', 'tab'].includes(placement)) throw Error('Unknown mini app placement.');
      const requestId = randomUUID();
      let timer;
      try {
        await new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(Error('The mini app did not open in the active session.')), 8000);
          pendingPanels.set(requestId, { scope, id: app.id, resolve });
          scope.window.webContents.send('mini-apps:open-panel', { requestId, owner: scope.owner, workspaceId: scope.workspaceId,
            conversationId, id: app.id, edge: placement === 'tab' ? 'center' : placement });
        });
        if (!alive()) throw Error('The account or workspace changed.');
        return { app_id: app.id, opened: true };
      } finally { clearTimeout(timer); pendingPanels.delete(requestId); }
    }
    const live = () => {
      const matches = [...bindings.values()].filter(b => b.shellId === scope.shellId && b.owner === scope.owner
        && b.id === app.id && b.generation === app.generation && b.guest && !b.guest.isDestroyed()
        && (name !== 'call_app_tool' || b.instance === args.instance));
      return matches.find(binding => !binding.blockId) ?? matches[0];
    };
    if (name === 'list_app_tools') {
      let binding = live();
      if (!binding) {
        scope.window.webContents.send('mini-apps:agent-open', { owner: scope.owner, workspaceId: scope.workspaceId, id: app.id });
        const end = Date.now() + 7000;
        while (alive() && !binding && Date.now() < end) { await delay(50); binding = live(); }
      }
      if (!binding || !alive()) throw Error('The mini app could not open in this workspace.');
      const guest = binding.guest;
      const tools = await discover(guest, app.tools, () => alive() && live()?.guest === guest);
      if (!alive() || live()?.guest !== guest) throw Error('The mini app closed. Discover it again.');
      const { page, next_offset } = pageOf(tools, args.offset);
      return { instance: binding.instance, tools: page, next_offset };
    }
    if (name !== 'call_app_tool') throw Error('Unknown mini app operation.');
    const binding = live();
    if (!binding || binding.instance !== args.instance || !app.tools.includes(args.tool)) throw Error('Discover the tools of this mini app again.');
    if (typeof args.input_json !== 'string' || args.input_json.length > 24000) throw Error('Invalid tool input.');
    const input = JSON.parse(args.input_json);
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Expected a JSON object.');
    const value = await invokeTool(binding.guest, args.tool, input);
    if (!alive() || live()?.instance !== args.instance) throw Error('The app changed. Inspect its state before retrying.');
    if (!value || typeof value.ok !== 'boolean' || (value.ok && !Object.hasOwn(value, 'value'))) throw Error('The app returned an invalid v2 result. Inspect its state before retrying.');
    if (!value.ok) throw Error(typeof value.error === 'string' ? value.error : 'Mini app operation failed.');
    return value.value;
  }
  async function command(name, args, window) {
    const { owner, id } = args;
    // A local Home can use the shipped board, but has no workspace, profiles,
    // agent privileges, catalog or installation commands. Retry I/O on demand.
    if (owner === LOCAL_HOME && name !== 'mini_apps_context') {
      const scope = scopes.get(window.webContents.id);
      if (scope?.window !== window || scope.owner !== owner || args.workspaceId !== undefined ||
          !(name === 'mini_apps_todo' || (name === 'mini_apps_open' && id === 'kanban'))) throw Error('Local board unavailable.');
      store.ensureDefaultBoard(owner);
    }
    switch (name) {
      case 'mini_apps_reviews':
      case 'mini_apps_review_save':
      case 'mini_apps_publisher_warnings':
      case 'mini_apps_community_list':
      case 'mini_apps_community_file':
      case 'mini_apps_publish': {
        if (!owner?.startsWith('account/') || scopes.get(window.webContents.id)?.owner !== owner) throw Error('Sign in to Nextbrowser to use the community catalog.');
        if (name === 'mini_apps_publish') {
          await validateInstallation(parsePackage(args.publication?.package));
          if (window.isDestroyed() || scopes.get(window.webContents.id)?.owner !== owner) throw Error('Your account changed.');
        }
        return require('./community.cjs').catalogCommand(name, args, (route, body) => catalogRequest(owner, route, body));
      }
      case 'mini_apps_panel_ready': {
        const pending = pendingPanels.get(args.requestId);
        const scope = agentScope(window.webContents, args.workspaceId);
        if (scope && scope.owner === owner && pending?.scope === scope && pending.id === id) pending.resolve();
        return;
      }
      case 'mini_apps_context': return setScope(window, owner, args.workspaceId, args.profiles);
      case 'mini_apps_todo': {
        const scope = owner === LOCAL_HOME ? scopes.get(window.webContents.id) : agentScope(window.webContents, args.workspaceId);
        if (!scope || scope.owner !== owner || scope.window !== window) throw Error('The active account or workspace changed.');
        return require('./kanban-home.cjs').kanbanHome(store, officialBoard, args, saveState);
      }
      case 'mini_apps_list': {
        const installed = store.list(owner);
        if (workspaceApps && owner?.startsWith('account/')) {
          const entries = await workspaceApps.list(owner.slice('account/'.length));
          for (const { id, label, group } of entries) installed.push({
            id, name: label, group, generation: id, pinned: false, railIndex: -1,
            apiVersion: 2, version: '', description: '', icon: 'grid', permissions: [], tools: [],
          });
        }
        return { installed, catalog: catalogIds.map(catalogEntry) };
      }
      case 'mini_apps_set_widget':
        store.setWidget(owner, id, args.blockId, args.surface, args.size);
        libraryChanged();
        return;
      case 'mini_apps_inspect': return metadata(parsePackage(args.raw));
      case 'mini_apps_set_pinned':
        store.setPinned(owner, id, args.pinned);
        libraryChanged();
        return;
      case 'mini_apps_move_pinned':
        store.movePinned(owner, args.source, args.target, args.position);
        libraryChanged();
        return;
      case 'mini_apps_install': {
        const shellId = window.webContents.id;
        const scope = scopes.get(shellId);
        const raw = args.catalog === true ? catalog(id) : args.raw;
        const candidate = parsePackage(raw);
        if (catalogIds.includes(candidate.id) && !isDeepStrictEqual(candidate, parsePackage(catalog(candidate.id)))) {
          throw Error('This ID belongs to the catalog app. Choose a different ID in your manifest.');
        }
        if (args.publicationId) {
          if (!owner?.startsWith('account/') || scope?.owner !== owner || !/^[a-f0-9-]{36}$/i.test(args.publicationId)) throw Error('Invalid catalog installation.');
          const route = '/v1/catalog/apps/' + candidate.id + '/' + candidate.version + '/package?publication=' + encodeURIComponent(args.publicationId);
          if (await catalogRequest(owner, route) !== raw) throw Error('The catalog package changed. Refresh your listing.');
        }
        await validateInstallation(candidate);
        if (window.isDestroyed() || scopes.get(shellId) !== scope || (scope && scope.owner !== owner)) throw Error('The account or workspace changed during installation.');
        const installed = store.install(owner, raw, args.previousGeneration, args.publicationId);
        libraryChanged();
        return installed;
      }
      case 'mini_apps_open':
        if (typeof id === 'string' && id.startsWith('workspace.')) {
          if (!workspaceApps || !owner?.startsWith('account/') || args.blockId || args.surface || args.popover) throw Error('This mini app is unavailable.');
          return workspaceApps.prepare(owner.slice('account/'.length), id, window);
        }
        return prepare(window, owner, id, args.blockId, args.surface, args.popover);
      case 'mini_apps_remove': {
        if (id === 'music-player') {
          for (const [key,item] of bindings) if (item.owner === owner && item.id === id) bindings.delete(key);
          await music.clear(owner);
        }
        if (id === 'swipeforge') {
          for (const [key,item] of bindings) if (item.owner === owner && item.id === id) bindings.delete(key);
          await swipeforge.clear({ owner, generation: store.read(owner, id).generation });
        }
        const removed = store.read(owner, id);
        if (removed.pkg.apiVersion === 3) {
          clearSyncCache(path.join(root, 'sync'), { owner, space: syncNamespace(removed), provider: removed.pkg.syncProvider });
        }
        store.remove(owner, id);
        libraryChanged();
        for (const [key, item] of bindings) if (item.owner === owner && item.id === id) revokePartition(key);
        return;
      }
      case 'mini_apps_download': {
        const raw = args.raw === undefined ? catalog(id) : args.raw;
        if (parsePackage(raw).id !== id) throw Error('Package ID changed.');
        const { canceled, filePath } = await dialog.showSaveDialog(window, { defaultPath: (id ?? 'kanban') + '.nbmini.json', filters: [{ name: 'Mini app package', extensions: ['json'] }] });
        if (!canceled && filePath) await fs.promises.writeFile(filePath, raw, 'utf8');
        return;
      }
      default: throw Error('Unknown mini app action.');
    }
  }
  return { command, guardWindow, agentScope, agentTool, installedApps, isGuest: contents => guestSessions.has(contents.session) };
}
module.exports = { createHost };
