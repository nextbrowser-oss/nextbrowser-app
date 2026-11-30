const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { openTab, sleep } = require('./cdp-page.cjs');

// Publishes a SwipeForge video through the user's own browser profile: the app
// opens a tab in that profile, uploads the file on the platform's own page and
// presses the platform's own Post button. The profile's sign-in, proxy and
// fingerprint are the ones the user already uses there.
//
// Pages are read by structure (data attributes, roles, input types), not by
// button text: profiles show these sites in many languages.

class Stop extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}
const signIn = name => new Stop('signin', `Sign in to ${name} in this profile, then try again.`);

const lastDialog = `[...document.querySelectorAll('[role=dialog]')].filter(d => d.getBoundingClientRect().width > 0).pop()`;

// Turns on the first switch inside a container (AI-generated content labels).
// Best effort: a missing or hidden switch is left alone. Returns 'clicked',
// 'on' (already on) or null.
async function turnOn(page, container) {
  const target = await page.evaluate(`(() => { const box = (${container}); if (!box) return null;
    const sw = box.querySelector('[role=switch], input[type=checkbox]'); if (!sw) return null;
    if (sw.checked === true || sw.getAttribute('aria-checked') === 'true') return 'on';
    let el = sw; while (el && el !== box.parentElement && !(el.getBoundingClientRect().width > 0)) el = el.parentElement;
    if (!el) return null; el.setAttribute('data-nb-switch', '1'); return 'off'; })()`).catch(() => null);
  if (target !== 'off') return target;
  const clicked = await page.click(`document.querySelector('[data-nb-switch]')`).then(() => 'clicked', () => null);
  await page.evaluate(`document.querySelector('[data-nb-switch]')?.removeAttribute('data-nb-switch')`).catch(() => {});
  return clicked;
}

// Rich editors can reset themselves right after they mount: type, read the
// text back, and type again when a line is missing.
async function write(page, editor, text, options) {
  const lines = String(text).split('\n').map(line => line.trim()).filter(Boolean);
  for (let attempt = 0; attempt < 3; attempt++) {
    await sleep(attempt ? 1500 : 800);
    await page.type(editor, text, options);
    await sleep(600);
    const shown = await page.evaluate(`((${editor})?.innerText ?? (${editor})?.value ?? '').replace(/\\s+/g, ' ')`).catch(() => '');
    if (lines.every(line => shown.includes(line.replace(/\s+/g, ' ')))) return;
  }
  throw new Stop('failed', 'The site did not keep the caption. Check the browser window.');
}

async function tiktok(page, input, ctx) {
  const modal = `[...document.querySelectorAll('.TUXModal[role=dialog]')].pop()`;
  // Tips and "turn on checks?" prompts: answer with the neutral button.
  async function dismiss() {
    for (let i = 0; i < 4; i++) {
      const open = await page.evaluate(`!!(${modal})`).catch(() => false);
      if (!open) return;
      await page.click(`(() => { const b = [...(${modal}).querySelectorAll('button')]; return b.find(x => !/--type-primary/.test(x.className)) ?? b[0]; })()`).catch(() => {});
      await sleep(700);
    }
  }
  ctx.step('Opening TikTok Studio');
  await page.navigate('https://www.tiktok.com/tiktokstudio/upload?from=webapp');
  const state = await page.waitFor(`(() => { if (/\\/login/.test(location.pathname)) return 'signin';
    return document.querySelector('input[type=file][accept^="video"]') ? 'ready' : ''; })()`, { timeoutMs: 90_000, label: 'TikTok Studio' });
  if (state === 'signin') throw signIn('TikTok');
  ctx.step('Uploading the video');
  await page.setFiles(`document.querySelector('input[type=file][accept^="video"]')`, [input.file]);
  const editor = `document.querySelector('[data-e2e=caption_container] [contenteditable=true]')`;
  await page.waitFor(editor, { timeoutMs: 5 * 60_000, label: 'the TikTok editor' });
  await sleep(1500);
  await dismiss();
  ctx.step('Writing the caption');
  await write(page, editor, input.caption);
  await page.key('Escape');
  // The AI-generated label sits under the collapsed advanced settings and asks for confirmation.
  await page.click(`document.querySelector('[data-e2e=advanced_settings_container].collapsed .more-btn')`).catch(() => {});
  await sleep(800);
  if (await turnOn(page, `document.querySelector('[data-e2e=aigc_container]')`) === 'clicked') {
    await sleep(1000);
    await page.click(`(() => { const d = ${modal}; return d && [...d.querySelectorAll('button')].find(b => /--type-primary/.test(b.className)); })()`).catch(() => {});
    await sleep(700);
  }
  await dismiss();
  ctx.step('Waiting for TikTok to finish the upload');
  const post = `document.querySelector('[data-e2e=post_video_button]')`;
  await page.waitFor(`!!document.querySelector('[data-e2e=upload_status_container] .info-status.success') && (${post})?.getAttribute('aria-disabled') !== 'true'`,
    { timeoutMs: 60 * 60_000, everyMs: 1500, label: 'the TikTok upload' });
  await dismiss();
  await ctx.final();
  ctx.step('Posting');
  await page.click(post);
  for (let i = 0; i < 3; i++) {
    const next = await page.waitFor(`(() => { if (!location.pathname.includes('/upload') || !(${post})) return 'posted';
      return (${modal}) ? 'modal' : ''; })()`, { timeoutMs: 3 * 60_000, label: 'TikTok to confirm the post' });
    if (next === 'posted') return { url: 'https://www.tiktok.com/tiktokstudio/content' };
    // A confirmation after Post ("post now?") is answered with its primary button.
    await page.click(`(() => { const b = [...(${modal}).querySelectorAll('button')]; return b.find(x => /--type-primary/.test(x.className)) ?? b.pop(); })()`);
    await sleep(1500);
  }
  throw new Stop('failed', 'TikTok did not confirm the post. Check the browser window.');
}

async function facebook(page, input, ctx) {
  const composer = `(() => { const d = ${lastDialog}; return d && (d.querySelector('input[type=file][accept*=video]') || d.querySelector('[contenteditable=true][role=textbox]') || /reel/i.test(location.pathname)) ? d : null; })()`;
  // The composer's main action (Next, then Post) is its last button.
  const action = `(() => { const d = ${composer}; if (!d) return null; const b = [...d.querySelectorAll('[role=button]')].filter(x => x.getBoundingClientRect().width > 0).pop();
    return b && b.getAttribute('aria-disabled') !== 'true' ? b : null; })()`;
  const editor = `(${composer})?.querySelector('[contenteditable=true][role=textbox]')`;
  ctx.step('Opening Facebook');
  await page.navigate('https://www.facebook.com/reels/create/');
  const state = await page.waitFor(`(() => { if (/^\\/(login|checkpoint)/.test(location.pathname) || document.querySelector('input[name=email]')) return /checkpoint/.test(location.pathname) ? 'blocked' : 'signin';
    return document.querySelector('[role=dialog] input[type=file][accept*=video]') ? 'ready' : ''; })()`, { timeoutMs: 90_000, label: 'the Facebook reel composer' });
  if (state === 'signin') throw signIn('Facebook');
  if (state === 'blocked') throw new Stop('blocked', 'Facebook asks this profile to confirm the account. Finish that in the browser, then try again.');
  ctx.step('Uploading the video');
  await page.setFiles(`[...document.querySelectorAll('[role=dialog] input[type=file][accept*=video]')].pop()`, [input.file]);
  for (let i = 0; i < 4 && !(await page.evaluate(`!!(${editor})`).catch(() => false)); i++) {
    await page.waitFor(action, { timeoutMs: 30 * 60_000, everyMs: 1000, label: 'Facebook to accept the video' });
    await page.click(action);
    await sleep(2500);
  }
  await page.waitFor(editor, { timeoutMs: 60_000, label: 'the reel description' });
  ctx.step('Writing the description');
  await write(page, editor, input.caption);
  await page.key('Escape');
  await turnOn(page, `(() => { const d = ${composer}; const sw = d && [...d.querySelectorAll('[role=switch], input[type=checkbox]')]
    .find(x => /(^|[^\\p{L}])(AI|IA|KI|ИИ|ШІ|SI|YZ|TI)([^\\p{L}]|$)/u.test(x.getAttribute('aria-label') ?? '')); return sw?.parentElement ?? null; })()`);
  ctx.step('Waiting for Facebook to finish the upload');
  await page.waitFor(action, { timeoutMs: 60 * 60_000, everyMs: 1500, label: 'the Facebook upload' });
  await ctx.final();
  ctx.step('Posting');
  await page.click(action);
  await page.waitFor(`!(${editor})`, { timeoutMs: 10 * 60_000, everyMs: 1000, label: 'Facebook to publish the reel' });
  return { url: null };
}

async function instagram(page, input, ctx) {
  const dialog = lastDialog;
  // Header action of the create dialog (Next, Share): the right-most button in its top strip.
  const headerAction = `(() => { const d = ${dialog}; if (!d) return null; const top = d.getBoundingClientRect().top;
    const b = [...d.querySelectorAll('[role=button], button')].filter(x => { const r = x.getBoundingClientRect(); return r.width > 0 && r.top - top < 70; });
    return b.sort((a, c) => c.getBoundingClientRect().right - a.getBoundingClientRect().right)[0] ?? null; })()`;
  const editor = `(${dialog})?.querySelector('[contenteditable=true][role=textbox]')`;
  const file = `(${dialog})?.querySelector('input[type=file]')`;
  ctx.step('Opening Instagram');
  await page.navigate('https://www.instagram.com/');
  const state = await page.waitFor(`(() => { const p = location.pathname;
    if (/^\\/accounts\\/(suspended|disabled)|^\\/challenge/.test(p)) return 'blocked';
    if (/^\\/accounts\\/login/.test(p) || document.querySelector('input[name=username]')) return 'signin';
    return document.querySelector('nav a[href="/"], a[href="/explore/"]') ? 'ready' : ''; })()`, { timeoutMs: 90_000, label: 'Instagram' });
  if (state === 'signin') throw signIn('Instagram');
  if (state === 'blocked') throw new Stop('blocked', 'Instagram asks this profile to confirm or restore the account. Finish that in the browser, then try again.');
  ctx.step('Opening the composer');
  // "Create" is the only menu link whose icon is a plus inside a rounded square; find it by
  // its label in common languages first, then fall back to the second-to-last icon link.
  const create = `(() => { const labels = /^(New post|Create|Nueva publicación|Crear|Novo post|Nova publicação|Criar|Nouvelle publication|Créer|Neuer Beitrag|Erstellen|Nuovo post|Crea|Nieuw bericht|Maken|Nowy post|Utwórz|Новая публикация|Создать|Нова публікація|Створити|Yeni gönderi|Oluştur|Postare nouă|Creează|Nový příspěvek|Vytvořit|Uus postitus|Loo)$/i;
    const svg = [...document.querySelectorAll('svg[aria-label]')].find(s => labels.test(s.getAttribute('aria-label')));
    return svg?.closest('a, [role=link], [role=button]') ?? null; })()`;
  await page.waitFor(create, { timeoutMs: 30_000, label: 'the Instagram create button' });
  await page.click(create);
  // Newer layouts open a small menu (Post / AI / Live) before the dialog: its first item is Post.
  const opened = await page.waitFor(`(() => { if (${file}) return 'dialog'; const menu = [...document.querySelectorAll('[role=menu], [role=dialog]')].pop();
    return menu && menu.querySelector('a, [role=link], [role=menuitem], [role=button]') ? 'menu' : ''; })()`, { timeoutMs: 20_000, label: 'the Instagram composer' });
  if (opened === 'menu') {
    await page.click(`[...document.querySelectorAll('[role=menu], [role=dialog]')].pop().querySelector('a, [role=link], [role=menuitem], [role=button]')`);
    await page.waitFor(file, { timeoutMs: 20_000, label: 'the Instagram composer' });
  }
  ctx.step('Uploading the video');
  await page.setFiles(file, [input.file]);
  // "Video posts are now shared as reels": a one-button notice.
  for (let i = 0; i < 5 && !(await page.evaluate(`!!(${editor})`).catch(() => false)); i++) {
    const step = await page.waitFor(`(() => { const d = ${dialog}; if (!d) return ''; if (d.querySelector('[contenteditable=true][role=textbox]')) return 'caption';
      const only = [...d.querySelectorAll('button')].filter(b => b.getBoundingClientRect().width > 0); if (only.length === 1 && !(${headerAction})) return 'notice';
      return (${headerAction}) ? 'next' : ''; })()`, { timeoutMs: 5 * 60_000, label: 'the Instagram composer' });
    if (step === 'caption') break;
    if (step === 'notice') await page.click(`[...(${dialog}).querySelectorAll('button')].find(b => b.getBoundingClientRect().width > 0)`);
    else await page.click(headerAction);
    await sleep(2000);
  }
  await page.waitFor(editor, { timeoutMs: 60_000, label: 'the Instagram caption' });
  ctx.step('Writing the caption');
  await write(page, editor, input.caption);
  await page.key('Escape');
  await ctx.final();
  ctx.step('Posting');
  await page.click(headerAction);
  await page.waitFor(`!(${editor})`, { timeoutMs: 30 * 60_000, everyMs: 1500, label: 'Instagram to share the reel' });
  return { url: null };
}

async function youtube(page, input, ctx) {
  ctx.step('Opening YouTube Studio');
  await page.navigate('https://www.youtube.com/upload');
  const state = await page.waitFor(`(() => { if (location.host === 'accounts.google.com') return 'signin';
    if (document.querySelector('ytcp-channel-creation-dialog, ytd-channel-creation-dialog-renderer')) return 'nochannel';
    return location.host === 'studio.youtube.com' && document.querySelector('input[type=file]') ? 'ready' : ''; })()`, { timeoutMs: 90_000, label: 'YouTube Studio' });
  if (state === 'signin') throw signIn('YouTube');
  if (state === 'nochannel') throw new Stop('blocked', 'This Google account has no YouTube channel yet. Create one in the browser, then try again.');
  // The upload request with the "finalize" command is the only language-free sign that the file is in.
  let uploaded = false;
  const requests = new Map();
  page.on('Network.requestWillBeSent', p => { if (/upload\.youtube\.com|\/upload\//.test(p.request.url) && /finalize/i.test(JSON.stringify(p.request.headers))) requests.set(p.requestId, true); });
  page.on('Network.loadingFinished', p => { if (requests.has(p.requestId)) uploaded = true; });
  await page.call('Network.enable', {}).catch(() => {});
  ctx.step('Uploading the video');
  await page.setFiles(`document.querySelector('ytcp-uploads-file-picker input[type=file]') ?? document.querySelector('input[type=file]')`, [input.file]);
  const title = `document.querySelector('#title-textarea #textbox, ytcp-video-title #textbox')`;
  await page.waitFor(title, { timeoutMs: 5 * 60_000, label: 'the YouTube details form' });
  await sleep(1500);
  ctx.step('Filling in the details');
  await write(page, title, input.title, { multiline: false });
  if (input.description) await write(page, `document.querySelector('#description-textarea #textbox, ytcp-video-description #textbox')`, input.description);
  await page.click(`document.querySelector('tp-yt-paper-radio-button[name=VIDEO_MADE_FOR_KIDS_NOT_MFK]')`);
  await page.click(`document.querySelector('tp-yt-paper-radio-button[name=VIDEO_HAS_ALTERED_CONTENT_YES]')`).catch(() => {});
  const visibility = `document.querySelector('tp-yt-paper-radio-button[name=PUBLIC]')`;
  for (let i = 0; i < 4 && !(await page.evaluate(`!!(${visibility})?.getBoundingClientRect().width`).catch(() => false)); i++) {
    await page.click(`document.querySelector('#next-button')`);
    await sleep(1500);
  }
  await page.waitFor(`(${visibility})?.getBoundingClientRect().width`, { timeoutMs: 60_000, label: 'the YouTube visibility step' });
  await page.click(visibility);
  ctx.step('Waiting for YouTube to finish the upload');
  await page.waitFor(`document.querySelector('#done-button')?.getAttribute('aria-disabled') !== 'true'`, { timeoutMs: 10 * 60_000, label: 'the YouTube publish button' });
  const until = Date.now() + 60 * 60_000;
  while (!uploaded && Date.now() < until && !page.closed) await sleep(1500);
  await ctx.final();
  ctx.step('Publishing');
  await page.click(`document.querySelector('#done-button')`);
  const url = await page.waitFor(`(() => { const a = document.querySelector('ytcp-video-share-dialog a[href*="youtu"], ytcp-video-info a[href*="youtu"]'); return a?.href ?? (document.querySelector('ytcp-uploads-dialog[opened], ytcp-uploads-dialog tp-yt-paper-dialog[opened]') ? '' : 'closed'); })()`,
    { timeoutMs: 5 * 60_000, label: 'YouTube to publish the video' });
  return { url: url === 'closed' ? null : url };
}

const PLATFORMS = {
  youtube: { name: 'YouTube', flow: youtube, signIn: 'https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fstudio.youtube.com%2F' },
  tiktok: { name: 'TikTok', flow: tiktok, signIn: 'https://www.tiktok.com/login' },
  instagram: { name: 'Instagram', flow: instagram, signIn: 'https://www.instagram.com/accounts/login/' },
  facebook: { name: 'Facebook', flow: facebook, signIn: 'https://www.facebook.com/login/' },
};
const LIMITS = { youtube: 5000, tiktok: 4000, instagram: 2200, facebook: 5000 };

function createProfilePublisher({ endpointFor, tmpRoot = path.join(os.tmpdir(), 'nextbrowser-swipeforge-uploads'), openTabImpl = openTab, now = Date.now,
  dryRun = process.env.NEXTBROWSER_PROFILE_PUBLISH_DRY_RUN === '1' }) {
  const jobs = new Map();
  const queues = new Map();
  const view = job => ({ id: job.id, contentId: job.contentId, platform: job.platform, profile: job.profile, profileLabel: job.profileLabel, state: job.state,
    step: job.step, error: job.error, url: job.url, updatedAt: new Date(job.updatedAt).toISOString() });
  const touch = (job, patch) => { Object.assign(job, patch, { updatedAt: now() }); };
  async function run(job, input) {
    const dir = path.join(tmpRoot, job.id);
    let outcome;
    try {
      if (job.cancelled) throw new Stop('cancelled', 'Cancelled.');
      touch(job, { state: 'running', step: 'Downloading the video' });
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      const file = await input.download(dir);
      if (job.cancelled) throw new Stop('cancelled', 'Cancelled.');
      touch(job, { step: 'Starting the browser profile' });
      const endpoint = await input.endpoint();
      if (job.cancelled) throw new Stop('cancelled', 'Cancelled.');
      job.page = await openTabImpl(endpoint, null);
      const ctx = {
        step: text => { if (job.cancelled) throw new Stop('cancelled', 'Cancelled.'); touch(job, { step: text }); },
        final: async () => { if (job.cancelled) throw new Stop('cancelled', 'Cancelled.'); if (dryRun) throw new Stop('dry', 'Ready to post. Test mode stopped before the final click.'); },
      };
      const result = await PLATFORMS[job.platform].flow(job.page, { file, title: input.title, caption: input.caption, description: input.caption }, ctx);
      outcome = { state: 'done', step: 'Posted', url: result?.url ?? null };
      await job.page.close().catch(() => {});
      job.page = null;
    } catch (error) {
      const kind = job.cancelled ? 'cancelled' : error instanceof Stop ? error.kind : 'failed';
      outcome = { state: kind === 'dry' ? 'ready' : kind, error: kind === 'cancelled' ? 'Cancelled.' : String(error.message || 'Publishing failed.').slice(0, 300) };
      if (kind === 'signin') await job.page?.navigate(PLATFORMS[job.platform].signIn).catch(() => {});
      // The tab stays open on failure so the person can see what the site showed.
      if (job.page) { await job.page.front(); job.page.detach(); job.page = null; }
    } finally {
      try {
        await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      } catch {
        const warning = 'The temporary video folder could not be removed.';
        outcome.error = outcome.error ? outcome.error + ' ' + warning : warning;
      }
      touch(job, outcome);
    }
  }
  function publish({ owner, profile, platform, contentId, title, caption, download, endpoint }) {
    if (!PLATFORMS[platform]) throw Error('Choose YouTube, TikTok, Instagram or Facebook.');
    if (typeof title !== 'string' || typeof caption !== 'string') throw Error('Write a caption first.');
    const text = caption.trim().slice(0, LIMITS[platform]);
    const job = { id: randomUUID(), owner, contentId, platform, profile: profile.name, profileLabel: profile.label || profile.name, state: 'queued', step: 'Waiting for the profile',
      error: null, url: null, updatedAt: now(), cancelled: false, page: null };
    jobs.set(job.id, job);
    for (const [id, old] of jobs) if (jobs.size > 60 && !['queued', 'running'].includes(old.state)) jobs.delete(id);
    // One tab at a time per profile: input events go to the page in front.
    const previous = queues.get(profile.name) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(() => run(job, { download, endpoint: endpoint ?? (() => endpointFor(profile)), title: title.trim().slice(0, 100) || 'Video', caption: text }));
    queues.set(profile.name, next);
    next.finally(() => { if (queues.get(profile.name) === next) queues.delete(profile.name); });
    return view(job);
  }
  function list(owner) { return [...jobs.values()].filter(job => job.owner === owner).map(view); }
  async function cancel(owner, id) {
    const job = jobs.get(id);
    if (!job || job.owner !== owner) throw Error('Unknown publishing job.');
    if (!['queued', 'running'].includes(job.state)) return view(job);
    job.cancelled = true;
    await job.page?.close().catch(() => {});
    return view(job);
  }
  function forget(owner) { for (const job of jobs.values()) if (job.owner === owner) { job.cancelled = true; job.page?.close().catch(() => {}); } }
  return { publish, list, cancel, forget, platforms: Object.keys(PLATFORMS), dryRun };
}

module.exports = { createProfilePublisher, PLATFORMS, Stop };
