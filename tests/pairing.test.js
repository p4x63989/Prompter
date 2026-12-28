'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function load() {
  const math = Object.create(Math);
  math.random = () => { throw new Error('Math.random must not be used for pairing'); };
  const context = vm.createContext({ crypto, TextEncoder, TextDecoder, Uint8Array, Math: math });
  vm.runInContext(read('pairing.js'), context);
  return context;
}

test('the pairing code is long, random and typed back correctly', () => {
  const p = load();
  const codes = new Set(Array.from({ length: 200 }, () => p.makePairingCode()));
  assert.strictEqual(codes.size, 200);
  for (const code of codes) {
    assert.match(code, /^[A-HJKMNP-Z2-9]{26}$/);
    assert.strictEqual(p.normalizePairingCode(p.formatPairingCode(code).toLowerCase()), code);
  }
  assert.strictEqual(p.normalizePairingCode('ABC234'), '');
  assert.strictEqual(p.normalizePairingCode(null), '');
});

test('the other device reads a message, the relay sees neither code nor title', async () => {
  const p = load();
  const code = p.makePairingCode();
  const a = await p.openPairingChannel(code);
  const b = await p.openPairingChannel(code);
  const sealed = await a.seal(a.stateTopic, { title: 'Demo title' });
  assert.ok(!Buffer.from(sealed).includes('Demo title'));
  assert.ok(!a.stateTopic.includes(code));
  assert.strictEqual((await b.open(b.stateTopic, sealed)).title, 'Demo title');
});

test('forged, changed, moved and replayed messages are refused', async () => {
  const p = load();
  const code = p.makePairingCode();
  const phone = await p.openPairingChannel(code);
  const host = await p.openPairingChannel(code);
  const stranger = await p.openPairingChannel(p.makePairingCode());
  const topic = host.cmdTopic;

  assert.strictEqual(await host.open(topic, Buffer.from('{"t":"toggle"}')), null);
  assert.strictEqual(await host.open(topic, await stranger.seal(topic, { t: 'toggle' })), null);
  assert.strictEqual(await host.open(topic, await phone.seal(host.stateTopic, { t: 'toggle' })), null);

  const changed = await phone.seal(topic, { t: 'toggle' });
  changed[changed.length - 1] ^= 1;
  assert.strictEqual(await host.open(topic, changed), null);

  const real = await phone.seal(topic, { t: 'toggle' });
  assert.strictEqual((await host.open(topic, real)).t, 'toggle');
  assert.strictEqual(await host.open(topic, real), null);
});

test('main.js uses the pairing code maker and leaves nothing on the relay', () => {
  const main = read('main.js');
  assert.match(main, /const code = makePairingCode\(\)/);
  assert.doesNotMatch(main, /retain\s*:\s*true/);
  assert.doesNotMatch(main, /publish\([^;]*JSON\.stringify/);
});
