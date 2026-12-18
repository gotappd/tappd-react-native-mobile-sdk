const test = require('node:test');
const assert = require('node:assert');
const { TappdGeofencing, createExpoGeofenceMonitor, defineExpoGeofenceTask } = require('../.test-build/geofences.js');

function fence(id, t = {}, dwellSeconds = 300) {
  return { id, name: id, latitude: -37.81, longitude: 144.96, radius: 150,
    triggers: { enter: t.enter !== false, exit: !!t.exit, dwell: !!t.dwell }, dwellSeconds };
}
function setup(fences, resync = 5000) {
  const store = new Map();
  const storage = { getItem: async (k) => store.get(k) ?? null, setItem: async (k, v) => { store.set(k, v); }, removeItem: async (k) => { store.delete(k); } };
  const ctx = { now: 1_800_000_000_000, fences, fetches: [], reports: [], regions: null, store };
  ctx.g = new TappdGeofencing({
    storage,
    now: () => ctx.now,
    fetch: async (p) => { ctx.fetches.push(p); return { geofences: ctx.fences, maxRegions: 20, resyncAfterMeters: resync }; },
    report: async (id, trigger, p, at) => { ctx.reports.push({ id, trigger, at: at.getTime() }); },
  });
  ctx.monitor = { setRegions: async (r) => { ctx.regions = r; }, currentPosition: async () => ({ latitude: -37.8136, longitude: 144.9631 }) };
  return ctx;
}
const triggers = (c) => c.reports.map((r) => r.trigger);

test('start fetches near the current position', async () => {
  const c = setup([fence('a'), fence('b', { enter: false, dwell: true })]);
  await c.g.start(c.monitor);
  assert.deepStrictEqual(c.fetches[0], { latitude: -37.8136, longitude: 144.9631 });
  assert.deepStrictEqual(c.regions.map((r) => r.id), ['a', 'b']);
  c.g.dispose();
});

test('entry once; exit not sent for entry-only geofence', async () => {
  const c = setup([fence('a')]);
  await c.g.start(c.monitor);
  await c.g.handleEvent('a', 'enter');
  await c.g.handleEvent('a', 'enter');
  await c.g.handleEvent('a', 'exit');
  assert.deepStrictEqual(triggers(c), ['enter']);
  c.g.dispose();
});

test('entry-only geofence: a second visit is reported', async () => {
  const c = setup([fence('a')]);
  await c.g.start(c.monitor);
  for (const t of ['enter', 'exit', 'enter', 'exit']) await c.g.handleEvent('a', t);
  assert.deepStrictEqual(triggers(c), ['enter', 'enter']);
  c.g.dispose();
});

test('being outside when watching starts is not an exit', async () => {
  const c = setup([fence('a', { exit: true })]);
  await c.g.start(c.monitor);
  await c.g.handleEvent('a', 'exit');
  assert.deepStrictEqual(triggers(c), []);
  await c.g.handleEvent('a', 'enter');
  await c.g.handleEvent('a', 'exit');
  assert.deepStrictEqual(triggers(c), ['enter', 'exit']);
  c.g.dispose();
});

test('exit-only geofence sends the exit and not the entry', async () => {
  const c = setup([fence('a', { enter: false, exit: true })]);
  await c.g.start(c.monitor);
  await c.g.handleEvent('a', 'enter');
  await c.g.handleEvent('a', 'exit');
  assert.deepStrictEqual(triggers(c), ['exit']);
  c.g.dispose();
});

test('dwell sent when due, with the time it was reached', async () => {
  const c = setup([fence('a', { enter: false, dwell: true }, 300)]);
  await c.g.start(c.monitor);
  const t0 = c.now;
  await c.g.handleEvent('a', 'enter');
  c.now += 299_000; await c.g.checkDwell();
  assert.deepStrictEqual(c.reports, []);
  c.now += 600_000; await c.g.checkDwell(); await c.g.checkDwell();
  assert.deepStrictEqual(c.reports, [{ id: 'a', trigger: 'dwell', at: t0 + 300_000 }]);
  c.g.dispose();
});

test('exit after the dwell time sends dwell then exit; early exit cancels', async () => {
  const c = setup([fence('a', { exit: true, dwell: true }, 120), fence('b', { dwell: true }, 600)]);
  await c.g.start(c.monitor);
  c.g.onBackground();
  await c.g.handleEvent('a', 'enter');
  await c.g.handleEvent('b', 'enter');
  c.now += 300_000;
  await c.g.handleEvent('b', 'exit');
  await c.g.handleEvent('a', 'exit');
  c.now += 3_600_000; await c.g.checkDwell();
  assert.deepStrictEqual(c.reports.map((r) => r.id + ':' + r.trigger), ['a:enter', 'b:enter', 'a:dwell', 'a:exit']);
  c.g.dispose();
});

test('native dwell sent once', async () => {
  const c = setup([fence('a', { dwell: true })]);
  await c.g.start(c.monitor);
  await c.g.handleEvent('a', 'enter');
  await c.g.handleEvent('a', 'dwell');
  c.now += 3_600_000; await c.g.checkDwell();
  assert.deepStrictEqual(triggers(c), ['enter', 'dwell']);
  c.g.dispose();
});

test('refetches after moving far enough or when old', async () => {
  const c = setup([fence('a')]);
  await c.g.start(c.monitor);
  await c.g.updatePosition({ latitude: -37.82, longitude: 144.97 });
  assert.strictEqual(c.fetches.length, 1);
  c.fences = [fence('z')];
  await c.g.updatePosition({ latitude: -37.9, longitude: 145.1 });
  assert.strictEqual(c.fetches.length, 2);
  assert.deepStrictEqual(c.regions.map((r) => r.id), ['z']);
  c.now += 13 * 3600_000;
  await c.g.updatePosition({ latitude: -37.9, longitude: 145.1 });
  assert.strictEqual(c.fetches.length, 3);
  c.g.dispose();
});

test('state survives a new instance (app restart)', async () => {
  const c = setup([fence('a', { dwell: true }, 60)]);
  await c.g.start(c.monitor);
  await c.g.handleEvent('a', 'enter');
  c.g.dispose();
  const again = new TappdGeofencing({ storage: { getItem: async (k) => c.store.get(k) ?? null, setItem: async (k, v) => c.store.set(k, v), removeItem: async (k) => c.store.delete(k) },
    now: () => c.now + 120_000, fetch: async () => { throw new Error('offline'); }, report: async (id, trigger) => c.reports.push({ id, trigger }) });
  await again.start(c.monitor);
  assert.deepStrictEqual(triggers(c), ['enter', 'dwell']);
  again.dispose();
});

test('stop clears regions and state', async () => {
  const c = setup([fence('a')]);
  await c.g.start(c.monitor);
  await c.g.stop();
  assert.deepStrictEqual(c.regions, []);
  assert.strictEqual(c.store.size, 0);
});

test('expo monitor and task', async () => {
  const calls = [];
  const Location = {
    GeofencingEventType: { Enter: 1, Exit: 2 },
    startGeofencingAsync: async (t, r) => calls.push(['start', t, r]),
    stopGeofencingAsync: async (t) => calls.push(['stop', t]),
    hasStartedGeofencingAsync: async () => true,
    getLastKnownPositionAsync: async () => ({ coords: { latitude: 1, longitude: 2 } }),
  };
  const m = createExpoGeofenceMonitor(Location);
  await m.setRegions([fence('a')]); // entry only: both crossings are still watched
  assert.deepStrictEqual(calls[0][2][0], { identifier: 'a', latitude: -37.81, longitude: 144.96, radius: 150, notifyOnEnter: true, notifyOnExit: true });
  await m.setRegions([]);
  assert.deepStrictEqual(calls[1], ['stop', 'tappd-geofences']);
  assert.deepStrictEqual(await m.currentPosition(), { latitude: 1, longitude: 2 });

  let task; const handled = [];
  defineExpoGeofenceTask({ defineTask: (n, fn) => { task = fn; } }, Location, async () => ({ geofencing: { handleEvent: async (id, t) => handled.push([id, t]) } }));
  await task({ data: { eventType: 2, region: { identifier: 'a' } } });
  await task({ error: new Error('x') });
  assert.deepStrictEqual(handled, [['a', 'exit']]);
});
