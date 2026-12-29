'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');

test('the page sets a strict policy before it loads anything', () => {
  const html = read('index.html');
  const tag = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
  assert.ok(tag, 'policy meta tag is missing');
  assert.ok(tag.index < html.search(/<(link|script)\b/), 'policy must come before the first file');
  const policy = Object.fromEntries(tag[1].split(';').map(d => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v.join(' ')]));
  assert.strictEqual(policy['default-src'], "'self'");
  assert.strictEqual(policy['script-src'], "'self'");
  assert.strictEqual(policy['style-src'], "'self'");
  const relay = new URL(read('main.js').match(/const BROKER = '([^']+)'/)[1]);
  assert.strictEqual(policy['connect-src'], `'self' ${relay.origin}`);
  assert.match(html, /<meta name="referrer" content="no-referrer">/);
});

test('no inline script, handler or style that the policy would block', () => {
  for (const name of ['index.html', 'main.js']) {
    assert.doesNotMatch(read(name), /\sstyle=["']|<style\b|\son\w+=["']/, name);
  }
  assert.doesNotMatch(read('index.html'), /<script(?![^>]*\ssrc=)/);
});
