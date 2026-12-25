// DEV-only, Windows, local Clawbrowser. No endpoint, executable or CDP
// command is accepted from the renderer. Closing a viewer never stops a profile.
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');

async function isHeadless(pid) {
  // nbc may have reattached to a previously headed session. Read only a bool;
  // process arguments can contain private data and must not leave PowerShell.
  const script = `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; ` +
    `($p.Name -eq 'clawbrowser.exe' -and $p.CommandLine -match '(?:^|[\\s"])--headless=new(?:[\\s"]|$)')`;
  const executable = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { stdout } = await promisify(execFile)(executable, ['-NoProfile', '-NonInteractive', '-Command', script],
    { windowsHide: true, timeout: 8000, maxBuffer: 4096 });
  return stdout.trim() === 'True';
}

function createHeadlessLive({ scopeFor, execute, resolveStartPage, headless = isHeadless,
  connect = options => require('./headless-viewport.cjs').connectViewport(options) }) {
  const viewers = new Map();
  function reset(sender) {
    const view = viewers.get(sender);
    viewers.delete(sender);
    view?.stream?.close();
  }
  function revalidate(sender) {
    const view = viewers.get(sender);
    if (view && !view.current()) {
      reset(sender);
      if (view.stream && !sender.isDestroyed()) sender.send('headless-live:event', { id: view.id, type: 'error' });
    }
  }
  async function open(sender, { workspaceId, profile }) {
    const scope = scopeFor(sender, workspaceId);
    const name = profile === undefined ? 'default' : profile;
    const owner = scope?.owner;
    const allowed = () => owner?.startsWith('account/') && scope.owner === owner && !sender.isDestroyed() &&
      scopeFor(sender, workspaceId) === scope && typeof name === 'string' && name.trim() === name &&
      !!name && !name.startsWith('-') && name !== '__default' &&
      scope.profiles.some(p => p.name === (profile ?? '__default') && p.runtime === 'clawbrowser') &&
      (profile !== undefined || !scope.profiles.some(p => p.name === 'default'));
    if (!allowed()) throw Error('Invalid Live scope');
    reset(sender);
    const id = randomUUID();
    const current = () => viewers.get(sender)?.id === id && allowed();
    const check = () => { if (!current()) throw Error('Live scope changed'); };
    const view = { id, current };
    viewers.set(sender, view);
    async function managed(operation) {
      check();
      const args = ['--runtime', 'clawbrowser', ...(profile ? ['--profile', profile] : []), operation, '--format', 'json'];
      const result = await execute(args);
      check();
      const { ok, data } = JSON.parse(result.stdout);
      const s = data?.session;
      if (result.code !== 0 || !ok || s?.name !== name || s.source !== 'state_file' ||
          (s.runtime && s.runtime !== 'clawbrowser') || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(s.endpoint)) {
        throw Error('Invalid managed session');
      }
      return data;
    }
    function emit(event) {
      if (!current()) { revalidate(sender); return; }
      sender.send('headless-live:event', { ...event, id });
      if (event.type === 'error') reset(sender);
    }
    try {
      const status = await managed('status');
      const pid = Number(status.pid);
      if (status.status !== 'running' || !Number.isSafeInteger(pid) || pid <= 0) throw Error('Missing browser process');
      const ready = await headless(pid);
      check();
      if (!ready) return { restart: true };
      const { session, verify } = await managed('verify');
      if (session.endpoint !== status.session.endpoint || verify?.finalized !== true || verify.status !== 'pass' ||
          !Array.isArray(verify.checks) || !verify.checks.length || !verify.checks.every(c => c?.pass === true)) {
        throw Error('Unverified browser');
      }
      // Only the verified viewer can request the desktop's scoped start page.
      // Ignore all profile, URL and endpoint hints from toolbar actions.
      const checkBrowser = async () => {
        const status = await managed('status');
        if (status.status !== 'running' || Number(status.pid) !== pid || status.session.endpoint !== session.endpoint) {
          throw Error('Live browser changed');
        }
      };
      const startPage = async () => {
        await checkBrowser();
        const url = await resolveStartPage(sender, { runtime: 'clawbrowser', workspaceId, profile }, session.endpoint, pid);
        // Authorization and transport setup can outlive the managed process.
        await checkBrowser();
        if (!/^http:\/\/127\.0\.0\.1:\d+\/start\/[a-f0-9]{32}\/$/.test(url)) throw Error('Invalid start page');
        return url;
      };
      const stream = await connect({ endpoint: session.endpoint, pid, emit, current, startPage });
      if (!current()) { stream.close(); throw Error('Live scope changed'); }
      view.stream = stream;
      return { id };
    } finally {
      if (viewers.get(sender) === view && !view.stream) reset(sender);
    }
  }
  async function invoke(sender, args) {
    if (args.operation === 'open') return open(sender, args);
    const view = viewers.get(sender);
    if (args.operation === 'close') {
      if (view && view.id === args.id) reset(sender);
      return;
    }
    if (!view?.stream || args.id !== view.id || !view.current()) {
      revalidate(sender);
      throw Error('Inactive Live viewer');
    }
    await view.stream.command(args);
  }
  return { invoke, reset, revalidate, resetAll: () => { for (const sender of viewers.keys()) reset(sender); } };
}

module.exports = { createHeadlessLive };
