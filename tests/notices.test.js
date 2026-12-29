'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const between = (text, from, to) => text.slice(text.indexOf(from), text.indexOf(to, text.indexOf(from)));

test('both sides of the remote name the relay and what it receives', () => {
  const html = read('index.html');
  assert.match(read('main.js'), /const BROKER = 'wss:\/\/broker\.emqx\.io/, 'relay changed: update the notices');
  const notice = /EMQX receives the IP address of both devices\. The messages and the script title are encrypted/;
  assert.match(between(html, 'id="sheet-pair"', 'id="sheet-import"'), notice);
  assert.match(between(html, 'id="view-remote"', '</section>'), notice);
});

test('Settings says what is stored in the browser', () => {
  const settings = between(read('index.html'), 'id="sheet-settings"', 'id="sheet-pair"');
  assert.match(settings, /Your scripts and settings are stored only in this browser/);
  assert.match(settings, /Clearing the browser data deletes them/);
});
