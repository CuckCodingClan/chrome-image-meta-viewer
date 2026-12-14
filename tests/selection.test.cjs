const {test} = require('node:test');
const assert = require('node:assert/strict');
require('../modules/selection.js');
const S = globalThis.ImageMetaSelection;
const order = ['a', 'b', 'c', 'd', 'e'];
const sorted = set => [...set].sort();

test('toggle adds and removes without mutating the input', () => {
  const start = new Set(['a']);
  assert.deepEqual(sorted(S.toggle(start, 'b')), ['a', 'b']);
  assert.deepEqual(sorted(S.toggle(start, 'a')), []);
  assert.deepEqual(sorted(start), ['a']);
});

test('range is inclusive in visible order in both directions', () => {
  assert.deepEqual(S.range(order, 'b', 'd'), ['b', 'c', 'd']);
  assert.deepEqual(S.range(order, 'd', 'b'), ['b', 'c', 'd']);
  assert.deepEqual(S.range(order, 'x', 'c'), ['c']);
  assert.deepEqual(S.range(order, 'a', 'x'), []);
});

test('prune drops rows that are no longer visible', () => {
  assert.deepEqual(sorted(S.prune(new Set(['a', 'c', 'z']), ['c', 'a', 'b'])), ['a', 'c']);
  assert.deepEqual(sorted(S.prune(['a'], [])), []);
});

test('inOrder follows current visible order', () => {
  assert.deepEqual(S.inOrder(new Set(['e', 'a', 'c']), ['e', 'd', 'c', 'b', 'a']), ['e', 'c', 'a']);
});

test('plain click clears the multi-selection', () => {
  const r = S.applyClick({selected: new Set(['a', 'b']), anchor: 'a'}, {key: 'c', orderedKeys: order, currentKey: 'a'});
  assert.equal(r.plain, true);
  assert.equal(r.selected.size, 0);
  assert.equal(r.anchor, 'c');
});

test('first ctrl-click includes the current detail row', () => {
  const r = S.applyClick({selected: new Set(), anchor: ''}, {key: 'c', ctrl: true, orderedKeys: order, currentKey: 'a'});
  assert.equal(r.plain, false);
  assert.deepEqual(sorted(r.selected), ['a', 'c']);
  const r2 = S.applyClick(r, {key: 'a', ctrl: true, orderedKeys: order, currentKey: 'a'});
  assert.deepEqual(sorted(r2.selected), ['c']);
});

test('shift-click selects range from anchor; ctrl+shift extends', () => {
  const r = S.applyClick({selected: new Set(), anchor: ''}, {key: 'd', shift: true, orderedKeys: order, currentKey: 'b'});
  assert.deepEqual(sorted(r.selected), ['b', 'c', 'd']);
  const r2 = S.applyClick(r, {key: 'a', shift: true, orderedKeys: order, currentKey: 'b'});
  assert.deepEqual(sorted(r2.selected), ['a', 'b']);
  const r3 = S.applyClick({selected: new Set(['e']), anchor: 'e'}, {key: 'e', ctrl: true, orderedKeys: order});
  assert.equal(r3.selected.size, 0);
  const r4 = S.applyClick({selected: new Set(['a', 'b']), anchor: 'b'}, {key: 'd', ctrl: true, shift: true, orderedKeys: order});
  assert.deepEqual(sorted(r4.selected), ['a', 'b', 'c', 'd']);
});

test('shift range uses the new visible order after a sort change', () => {
  const resorted = ['e', 'c', 'a', 'd', 'b'];
  const r = S.applyClick({selected: new Set(['c', 'e']), anchor: 'c'}, {key: 'd', shift: true, orderedKeys: resorted});
  assert.deepEqual(sorted(r.selected), ['a', 'c', 'd']);
});

test('selections with hidden rows are pruned before applying a click', () => {
  const r = S.applyClick({selected: new Set(['z', 'a']), anchor: 'z'}, {key: 'b', ctrl: true, orderedKeys: order});
  assert.deepEqual(sorted(r.selected), ['a', 'b']);
});

test('selectAll returns every visible key', () => {
  assert.deepEqual(sorted(S.selectAll(order)), order);
});
