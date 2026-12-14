const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../modules/shortcuts.js');
const { SHORTCUTS, resolveShortcut, getHelpRows } = globalThis.ImageMetaShortcuts;

const ev = (key, extra = {}) => ({ key, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, typing: false, ...extra });

test('navigation keys resolve to image actions', () => {
  assert.equal(resolveShortcut(ev('ArrowDown')), 'nextImage');
  assert.equal(resolveShortcut(ev('j')), 'nextImage');
  assert.equal(resolveShortcut(ev('ArrowUp')), 'prevImage');
  assert.equal(resolveShortcut(ev('k')), 'prevImage');
  assert.equal(resolveShortcut(ev('Home')), 'firstImage');
  assert.equal(resolveShortcut(ev('End')), 'lastImage');
  assert.equal(resolveShortcut(ev('PageDown')), 'pageDown');
  assert.equal(resolveShortcut(ev('PageUp')), 'pageUp');
});

test('existing scope shortcuts are kept', () => {
  assert.equal(resolveShortcut(ev('1')), 'scopeHistogram');
  assert.equal(resolveShortcut(ev('2')), 'scopeWaveform');
  assert.equal(resolveShortcut(ev('3')), 'scopeVectorscope');
  assert.equal(resolveShortcut(ev('Tab')), 'nextScope');
  assert.equal(resolveShortcut(ev('Tab', { shiftKey: true })), 'prevScope');
});

test('shift distinguishes letter actions regardless of reported case', () => {
  assert.equal(resolveShortcut(ev('f')), 'fullscreenImage');
  assert.equal(resolveShortcut(ev('F', { shiftKey: true })), 'fullscreenScope');
  assert.equal(resolveShortcut(ev('F')), 'fullscreenImage'); // caps lock without shift
  assert.equal(resolveShortcut(ev('p')), 'nextPreviewMode');
  assert.equal(resolveShortcut(ev('P', { shiftKey: true })), 'prevPreviewMode');
  assert.equal(resolveShortcut(ev('v')), 'toggleVariants');
  assert.equal(resolveShortcut(ev('s')), 'cycleSort');
  assert.equal(resolveShortcut(ev('S', { shiftKey: true })), null); // no sort direction exists
  assert.equal(resolveShortcut(ev('o')), 'openImage');
  assert.equal(resolveShortcut(ev('c')), 'copyUrl');
  assert.equal(resolveShortcut(ev('d')), 'downloadVisible');
  assert.equal(resolveShortcut(ev('r')), 'rescan');
  assert.equal(resolveShortcut(ev('J', { shiftKey: true })), null);
});

test('search focus via slash and Ctrl/Cmd+F', () => {
  assert.equal(resolveShortcut(ev('/')), 'focusSearch');
  assert.equal(resolveShortcut(ev('f', { ctrlKey: true })), 'focusSearch');
  assert.equal(resolveShortcut(ev('f', { metaKey: true })), 'focusSearch');
  assert.equal(resolveShortcut(ev('F', { ctrlKey: true, shiftKey: true })), null);
});

test('help toggles with ? whether or not shift is reported', () => {
  assert.equal(resolveShortcut(ev('?')), 'toggleHelp');
  assert.equal(resolveShortcut(ev('?', { shiftKey: true })), 'toggleHelp');
});

test('browser and editing combos are not stolen', () => {
  for (const key of ['c', 'a', 'v', 'r', 's', 'd', 'o', 'p', 'j', 'k', '1', 'ArrowDown', 'Tab']) {
    assert.equal(resolveShortcut(ev(key, { ctrlKey: true })), null, `Ctrl+${key}`);
    assert.equal(resolveShortcut(ev(key, { metaKey: true })), null, `Cmd+${key}`);
    assert.equal(resolveShortcut(ev(key, { altKey: true })), null, `Alt+${key}`);
  }
  assert.equal(resolveShortcut(ev('f', { altKey: true, ctrlKey: true })), null);
  assert.equal(resolveShortcut(ev('Shift')), null);
  assert.equal(resolveShortcut(ev('x')), null);
  assert.equal(resolveShortcut({}), null);
  assert.equal(resolveShortcut(null), null);
});

test('typing suppresses everything except Escape', () => {
  for (const entry of SHORTCUTS) {
    for (const spec of entry.keys) {
      const parts = spec.split('+');
      const key = parts.pop();
      const e = ev(key, { typing: true, shiftKey: parts.includes('Shift'), ctrlKey: parts.includes('Mod') });
      assert.equal(resolveShortcut(e), entry.action === 'escape' ? 'escape' : null, spec);
    }
  }
  assert.equal(resolveShortcut(ev('Escape')), 'escape');
  assert.equal(resolveShortcut(ev('Escape', { shiftKey: true, typing: true })), 'escape');
});

test('every table key resolves back to its own action (no shadowing)', () => {
  for (const entry of SHORTCUTS) {
    for (const spec of entry.keys) {
      const parts = spec.split('+');
      const key = parts.pop();
      const e = ev(key, { shiftKey: parts.includes('Shift'), ctrlKey: parts.includes('Mod') });
      assert.equal(resolveShortcut(e), entry.action, spec);
    }
  }
});

test('help rows are generated from the table and cover every action', () => {
  const rows = getHelpRows(false);
  assert.equal(rows.length, SHORTCUTS.length);
  assert.deepEqual(rows.map((r) => r.action), SHORTCUTS.map((s) => s.action));
  for (const row of rows) {
    assert.ok(row.keys.length > 0, row.action);
    assert.ok(row.description, row.action);
  }
  const byAction = Object.fromEntries(rows.map((r) => [r.action, r.keys]));
  assert.deepEqual(byAction.focusSearch, ['/', 'Ctrl+F']);
  assert.deepEqual(getHelpRows(true).find((r) => r.action === 'focusSearch').keys, ['/', 'Cmd+F']);
  assert.deepEqual(byAction.fullscreenScope, ['Shift+F']);
  assert.deepEqual(byAction.fullscreenImage, ['f']);
  assert.deepEqual(byAction.prevScope, ['Shift+Tab']);
  assert.deepEqual(byAction.escape, ['Esc']);
});

test('content.js maps navigation actions onto selectAdjacentImage in visible order', () => {
  const vm = require('node:vm');
  const fs = require('node:fs');
  const path = require('node:path');
  const context = vm.createContext({ URL, console, setTimeout, clearTimeout,
    window: { location: { href: 'https://example.test/' } },
    chrome: { runtime: { onMessage: { addListener() {} } } } });
  for (const file of ['modules/shared.js', 'modules/shortcuts.js', 'content.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context);
  }
  const run = (code) => vm.runInContext(code, context);
  run(`var shown=[];updateSelectedRow=(src)=>{selectedImageSrc=src};loadAndShowMetadata=(img)=>shown.push(img.src);
    visibleListImages=Array.from({length:25},(_,i)=>({src:'https://example.test/'+i+'.jpg'}));
    selectedImageSrc=visibleListImages[0].src;`);
  const step = (action) => { run(`runShortcutAction(${JSON.stringify(action)},{})`); return run('selectedImageSrc'); };
  assert.equal(step('nextImage'), 'https://example.test/1.jpg');
  assert.equal(step('pageDown'), 'https://example.test/11.jpg');
  assert.equal(step('lastImage'), 'https://example.test/24.jpg');
  assert.equal(step('pageUp'), 'https://example.test/14.jpg');
  assert.equal(step('prevImage'), 'https://example.test/13.jpg');
  assert.equal(step('firstImage'), 'https://example.test/0.jpg');
  assert.equal(run('runShortcutAction("unknownAction",{})'), false);
});

test('only list navigation is repeatable while a key is held (R8)', () => {
  const { isRepeatableAction } = globalThis.ImageMetaShortcuts;
  for (const a of ['nextImage', 'prevImage', 'pageDown', 'pageUp']) assert.equal(isRepeatableAction(a), true, a);
  for (const a of ['downloadVisible', 'openImage', 'copyUrl', 'rescan', 'fullscreenImage', 'nextPreviewMode', 'toggleVariants', 'cycleSort', 'toggleHelp'])
    assert.equal(isRepeatableAction(a), false, a);
});
