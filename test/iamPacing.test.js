const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const p = require(path.join(__dirname, '../.test-build/iamPacing.js'));

const MIN = 60 * 1000;
const GAP = 30 * MIN;
const NOW = Date.UTC(2026, 11, 30, 12, 0, 0);
const at = (ms) => new Date(ms).toISOString();
const msg = (id, extra = {}) => ({ _id: id, displayPriority: 'normal', createdAt: at(NOW), triggerConfig: { type: 'immediate' }, ...extra });
const onEvent = (id, eventName, extra) => msg(id, { triggerConfig: { type: 'event', eventName }, ...extra });
const session = (mode = 'one_per_session') => p.touchPacing(p.emptyPacingState(mode), NOW, GAP);

/** Runs the queue the way the SDK does: pick, show, close, pick again. Returns the ids shown. */
function run(messages, state, now = NOW, events = {}) {
  const shown = [];
  const left = [...messages];
  for (let i = 0; i < 20; i++) {
    const picked = p.pickPacedMessage(left, state, now, (e) => events[e]);
    state = picked.state;
    if (!picked.message) break;
    shown.push(picked.message._id);
    state = p.recordPacedMessage(state, picked.message, now, left);
    left.splice(left.indexOf(picked.message), 1);
  }
  return { shown, state, left };
}

test('sequential shows everything, one after another', () => {
  assert.deepEqual(run([msg('a'), msg('b'), onEvent('c', 'X')], session('sequential')).shown, ['a', 'b', 'c']);
});

test('one scheduled message per session; the rest wait for the next one', () => {
  const first = run([msg('a'), msg('b')], session());
  assert.deepEqual(first.shown, ['a']);
  const sameSession = p.touchPacing(first.state, NOW + GAP, GAP);
  assert.deepEqual(run(first.left, sameSession, NOW + GAP).shown, []);
  const nextSession = p.touchPacing(first.state, NOW + GAP + 1, GAP);
  assert.deepEqual(run(first.left, nextSession, NOW + GAP + 1).shown, ['b']);
});

test('a page load or restart continues the session', () => {
  const first = run([msg('a'), msg('b')], session());
  const reloaded = p.touchPacing(p.parsePacingState(JSON.stringify(first.state)), NOW + MIN, GAP);
  assert.deepEqual(run(first.left, reloaded, NOW + MIN).shown, []);
});

test('an event message still shows after the scheduled one', () => {
  assert.deepEqual(run([msg('a'), msg('b'), onEvent('c', 'X')], session(), NOW, { X: NOW }).shown, ['a', 'c']);
});

test('same event: only the first shows, the others wait for the event to happen again', () => {
  const first = run([onEvent('high', 'X'), onEvent('low', 'X')], session(), NOW, { X: NOW });
  assert.deepEqual(first.shown, ['high']);
  // Next session, event not repeated (it is still within the SDK's one-hour memory)
  const later = NOW + 40 * MIN;
  const next = p.touchPacing(first.state, later, GAP);
  assert.deepEqual(run(first.left, next, later, { X: NOW }).shown, []);
  assert.deepEqual(run(first.left, next, later, { X: later }).shown, ['low']);
});

test('same event in the same session does not show the second message', () => {
  const first = run([onEvent('high', 'X'), onEvent('low', 'X')], session(), NOW, { X: NOW });
  assert.deepEqual(run(first.left, first.state, NOW + MIN, { X: NOW + MIN }).shown, []);
});

test('journey messages that react to an event follow the event rules', () => {
  const a = msg('a', { pacingEvent: 'X' });
  const b = msg('b', { pacingEvent: 'X' });
  const first = run([msg('s'), a, b], session());
  assert.deepEqual(first.shown, ['s', 'a']);
  // Held: does not come back as a scheduled message in the next session
  const later = NOW + 3 * 60 * MIN;
  assert.deepEqual(run(first.left, p.touchPacing(first.state, later, GAP), later).shown, []);
});

test('an old reaction takes the scheduled turn', () => {
  const old = msg('old', { pacingEvent: 'X', createdAt: at(NOW - 2 * 60 * MIN) });
  assert.deepEqual(run([msg('a'), old], session()).shown, ['a']);
  assert.deepEqual(run([old, msg('a')], session()).shown, ['old']);
});

test('two event messages per session at most', () => {
  const events = { X: NOW, Y: NOW, Z: NOW };
  assert.deepEqual(run([onEvent('x', 'X'), onEvent('y', 'Y'), onEvent('z', 'Z')], session(), NOW, events).shown, ['x', 'y']);
});

test('critical skips the limits and uses up the scheduled turn', () => {
  const critical = (id) => msg(id, { displayPriority: 'critical' });
  assert.deepEqual(run([critical('c1'), critical('c2'), msg('a')], session()).shown, ['c1', 'c2']);
});

test('page visit messages count as scheduled', () => {
  const page = msg('p', { triggerConfig: { type: 'page_visit', pagePath: '/pricing' } });
  assert.deepEqual(run([msg('a'), page], session()).shown, ['a']);
});

test('unreadable saved state and unknown modes fall back to sequential', () => {
  assert.equal(p.parsePacingState('{oops').mode, 'sequential');
  assert.equal(p.parsePacingState(null).mode, 'sequential');
  assert.equal(p.parsePacingState('{"held":{"a":1},"events":"x"}').events.length, 0);
  assert.equal(p.normalizePacingMode('new_mode'), 'sequential');
});

test('a device clock moved back starts a new session', () => {
  const shown = run([msg('a')], session()).state;
  assert.equal(p.touchPacing(shown, NOW - 24 * 60 * MIN, GAP).scheduledShown, false);
});
