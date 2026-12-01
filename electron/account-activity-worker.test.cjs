const test = require('node:test');
const assert = require('node:assert/strict');
const { createTimeline } = require('./account-activity-worker.cjs');

test('UTC intervals split at local midnight with a single visit and no duplicate milliseconds', () => {
  const sample = createTimeline(), midnight = new Date(2026,10,25).getTime();
  sample({owner:'a', focused:true, at:midnight-4000, monotonic:0});
  sample({owner:'a', focused:true, at:midnight, monotonic:4000});
  sample({owner:'a', focused:true, at:midnight, monotonic:4000});
  const [[,log]]=sample({owner:null, at:midnight+7000, monotonic:11000});
  assert.deepEqual(log.days, {'2026-11-24':{ms:4000,onlineMs:4000,sessions:1},'2026-11-25':{ms:7000,onlineMs:7000,sessions:0}});
  assert.deepEqual(sample({owner:null, at:midnight+18000, monotonic:22000}),[]);
});
test('wall clock changes do not create or erase hours, and sleep gaps are excluded', () => {
  const sample=createTimeline(), start=new Date(2026,10,25,12).getTime();
  sample({owner:'a',focused:true,at:start,monotonic:0});
  sample({owner:'a',focused:true,at:start+3605000,monotonic:5000});
  sample({owner:'a',focused:true,at:start+10000,monotonic:10000});
  const [[,log]]=sample({owner:null,at:start+3710000,monotonic:3710000});
  assert.equal(log.days['2026-11-25'].ms,10000);
  assert.equal(log.days['2026-11-25'].onlineMs,10000);
});
test('keeps historic totals and counts a new visit after 30 minutes away', () => {
  const sample=createTimeline(), at=new Date(2026,10,25,9).getTime();
  const seed=JSON.stringify({first:'2026-11-25',lastVisit:at-1800000,days:{'2026-11-25':{ms:3000,sessions:1}}});
  sample({owner:'a',focused:true,at,monotonic:0,seed});
  const [[,a],[,b]]=sample({owner:'b',focused:true,at:at+17000,monotonic:17000});
  assert.deepEqual(a.days['2026-11-25'],{ms:20000,onlineMs:17000,sessions:2});
  assert.deepEqual(b.days['2026-11-25'],{ms:0,onlineMs:0,sessions:1});
});

test('background time crosses midnight without extending a visit or backfilling legacy days', () => {
  const sample = createTimeline(), midnight = new Date(2026, 10, 30).getTime();
  const history = { first: '2026-11-28', lastVisit: 0, days: { '2026-11-28': { ms: 2000, sessions: 1 } } };
  const tick = (offset, focused) => sample({ owner: 'a', at: midnight + offset, monotonic: offset, focused });
  sample({ owner: 'a', at: midnight - 3000, monotonic: -3000, focused: true, seed: JSON.stringify(history) });
  tick(-1000, false);
  for (let offset = 0; offset <= 1_800_000; offset += 30_000) tick(offset, false);
  const [[, log]] = tick(1_801_000, true);
  assert.equal(log.onlineSince, '2026-11-29');
  assert.deepEqual(log.days, {
    '2026-11-28': { ms: 2000, sessions: 1 },
    '2026-11-29': { ms: 2000, onlineMs: 3000, sessions: 1 },
    '2026-11-30': { ms: 0, onlineMs: 1_801_000, sessions: 1 },
  });
});
