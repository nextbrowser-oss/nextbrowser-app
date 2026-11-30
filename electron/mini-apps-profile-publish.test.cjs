const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createProfilePublisher, PLATFORMS } = require('./mini-apps/profile-publish.cjs');

const wait = async (publisher, owner, id, states = ['queued', 'running']) => {
  for (let i = 0; i < 3000; i++) {
    const job = publisher.list(owner).find(j => j.id === id);
    if (!states.includes(job.state)) return job;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw Error('job did not finish');
};
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-profile-publish-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
// A page whose evaluations answer from a script of states, enough to walk a flow's branches.
function fakePage(answer) {
  const page = { closed: false, fronted: 0, navigated: [], files: [], clicks: [], typed: [], detached: false, closedByApp: false,
    navigate: async url => { page.navigated.push(url); }, evaluate: async expression => answer(expression, page),
    waitFor: async expression => { const value = await answer(expression, page); if (!value) throw Error('Timed out waiting for the page.'); return value; },
    setFiles: async (_expression, files) => { page.files.push(...files); }, click: async expression => { page.clicks.push(expression); },
    type: async (_expression, text) => { page.typed.push(text); }, key: async () => {}, call: async () => ({}), on: () => {},
    front: async () => { page.fronted++; }, detach: () => { page.detached = true; }, close: async () => { page.closedByApp = true; } };
  return page;
}

test('a site that asks to sign in stops the job and leaves the sign-in page in front', async t => {
  const page = fakePage(expression => expression.includes("'signin'") ? 'signin' : '');
  const publisher = createProfilePublisher({ endpointFor: async () => 'http://127.0.0.1:1', tmpRoot: fixture(t), openTabImpl: async () => page });
  const job = publisher.publish({ owner: 'a', profile: { name: 'p1', label: 'One', runtime: 'clawbrowser' }, platform: 'tiktok', contentId: 'c', title: 'T', caption: 'Caption',
    download: async dir => { const file = path.join(dir, 'v.mp4'); fs.writeFileSync(file, 'x'); return file; } });
  const done = await wait(publisher, 'a', job.id);
  assert.equal(done.state, 'signin');
  assert.match(done.error, /Sign in to TikTok/);
  assert.equal(page.navigated.at(-1), PLATFORMS.tiktok.signIn);
  assert.equal(page.fronted, 1);
  assert.equal(page.detached, true, 'the tab stays open for the person');
  assert.deepEqual(publisher.list('b'), [], 'jobs are per account');
});

test('jobs on one profile run one after another and the downloaded file is removed', async t => {
  const tmpRoot = fixture(t);
  const cleanupStarted = Promise.withResolvers();
  const allowCleanup = Promise.withResolvers();
  const remove = fs.promises.rm.bind(fs.promises);
  t.mock.method(fs.promises, 'rm', async (dir, options) => {
    cleanupStarted.resolve();
    await allowCleanup.promise;
    return remove(dir, options);
  });
  let running = 0, overlap = false;
  const publisher = createProfilePublisher({ endpointFor: async () => 'http://127.0.0.1:1', tmpRoot, openTabImpl: async () => {
    running++; if (running > 1) overlap = true;
    const page = fakePage(expression => { if (expression.includes("'signin'")) return 'signin'; return ''; });
    page.detach = () => { running--; };
    return page;
  } });
  const files = [];
  const download = async dir => { const file = path.join(dir, 'v.mp4'); fs.writeFileSync(file, 'x'); files.push(file); return file; };
  const profile = { name: 'p1', label: 'One', runtime: 'clawbrowser' };
  const first = publisher.publish({ owner: 'a', profile, platform: 'youtube', contentId: 'c', title: 'T', caption: 'C', download });
  const second = publisher.publish({ owner: 'a', profile, platform: 'facebook', contentId: 'c', title: 'T', caption: 'C', download });
  await cleanupStarted.promise;
  try {
    assert.deepEqual(publisher.list('a').map(job => job.state), ['running', 'queued']);
    assert.equal(fs.existsSync(files[0]), true);
  } finally {
    allowCleanup.resolve();
  }
  await wait(publisher, 'a', first.id);
  await wait(publisher, 'a', second.id);
  assert.equal(overlap, false);
  assert.equal(files.length, 2);
  for (const file of files) assert.equal(fs.existsSync(file), false);
});

test('test mode stops before the final click and keeps the tab open', async t => {
  const page = fakePage(expression => {
    if (expression.includes("'signin'")) return 'ready';
    if (expression.includes('innerText ?? ')) return 'Caption line';
    if (expression.startsWith('!!(') && expression.includes('TUXModal')) return false;
    return true;
  });
  const publisher = createProfilePublisher({ endpointFor: async () => 'http://127.0.0.1:1', tmpRoot: fixture(t), openTabImpl: async () => page, dryRun: true });
  const job = publisher.publish({ owner: 'a', profile: { name: 'p1', label: 'One', runtime: 'clawbrowser' }, platform: 'tiktok', contentId: 'c', title: 'T', caption: 'Caption line',
    download: async dir => { const file = path.join(dir, 'v.mp4'); fs.writeFileSync(file, 'x'); return file; } });
  const done = await wait(publisher, 'a', job.id);
  assert.equal(done.state, 'ready');
  assert.equal(page.files.length, 1);
  assert.deepEqual(page.typed, ['Caption line']);
  assert.equal(page.clicks.some(c => c.includes('post_video_button')), false, 'Post is never pressed in test mode');
  assert.equal(page.closedByApp, false);
});

test('a queued job can be cancelled and unknown platforms are refused', async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const publisher = createProfilePublisher({ endpointFor: () => gate.then(() => 'http://127.0.0.1:1'), tmpRoot: fixture(t), openTabImpl: async () => fakePage(() => '') });
  const download = async dir => { const file = path.join(dir, 'v.mp4'); fs.writeFileSync(file, 'x'); return file; };
  const profile = { name: 'p1', label: 'One', runtime: 'clawbrowser' };
  assert.throws(() => publisher.publish({ owner: 'a', profile, platform: 'myspace', contentId: 'c', title: 'T', caption: 'C', download }), /Choose YouTube, TikTok, Instagram or Facebook/);
  const job = publisher.publish({ owner: 'a', profile, platform: 'tiktok', contentId: 'c', title: 'T', caption: 'C', download });
  await publisher.cancel('a', job.id);
  release();
  assert.equal((await wait(publisher, 'a', job.id)).state, 'cancelled');
  await assert.rejects(publisher.cancel('b', job.id), /Unknown publishing job/);
});
