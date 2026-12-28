'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const file = (name) => fs.readFileSync(path.join(__dirname, '..', name));

test('no script is loaded from another site', () => {
  assert.doesNotMatch(file('index.html').toString(), /<script[^>]+src=["']?(https?:)?\/\//i);
  assert.doesNotMatch(file('main.js').toString(), /loadScriptTag\(\s*['"`](https?:)?\/\//);
});

test('the libraries are the published files, unchanged', () => {
  const sha256 = (name) => crypto.createHash('sha256').update(file(name)).digest('hex');
  assert.strictEqual(sha256('vendor/mqtt.min.js'), 'b088a7f9045df4e478dbc378f41125066e43d9c602755ee4c5cda0f3e9380ba0');
  assert.strictEqual(sha256('vendor/qrcode.min.js'), 'c541ef06327885a8415bca8df6071e14189b4855336def4f36db54bde8484f36');
});
