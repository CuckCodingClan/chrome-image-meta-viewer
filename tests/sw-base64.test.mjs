import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { loadServiceWorker } from './sw-harness.mjs';

function legacyBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

test('P6 chunked base64 is byte-identical to the previous implementation', async () => {
  const { ctx } = await loadServiceWorker({ fetch: async () => { throw new Error('no fetch'); } });
  let seed = 7;
  const rand = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed >>> 24; };
  for (const size of [0, 1, 2, 3, 4, 49151, 49152, 49153, 98305, 3 * 1024 * 1024 + 7]) {
    const bytes = new Uint8Array(size);
    for (let i = 0; i < size; i++) bytes[i] = rand();
    ctx.__bytes = bytes;
    const out = vm.runInContext('arrayBufferToBase64(__bytes.buffer)', ctx);
    assert.equal(out, legacyBase64(bytes), `size ${size}`);
    assert.equal(out, Buffer.from(bytes).toString('base64'));
    // Typed-array views with an offset must encode only the view.
    if (size > 10) {
      ctx.__view = bytes.subarray(3, size - 2);
      assert.equal(vm.runInContext('arrayBufferToBase64(__view)', ctx), Buffer.from(bytes.subarray(3, size - 2)).toString('base64'));
    }
  }
});

test('P6 uses native Uint8Array.prototype.toBase64 when present', async () => {
  const { ctx } = await loadServiceWorker({ fetch: async () => { throw new Error('no fetch'); } });
  let used = 0;
  const proto = Uint8Array.prototype;
  const had = Object.prototype.hasOwnProperty.call(proto, 'toBase64');
  const original = proto.toBase64;
  proto.toBase64 = function () { used++; return Buffer.from(this).toString('base64'); };
  try {
    ctx.__bytes = new Uint8Array([1, 2, 3, 250, 251]);
    assert.equal(vm.runInContext('arrayBufferToBase64(__bytes.buffer)', ctx), 'AQID+vs=');
    assert.equal(used, 1);
  } finally {
    if (had) proto.toBase64 = original; else delete proto.toBase64;
  }
});
