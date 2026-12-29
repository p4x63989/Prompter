'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');

test('the page can be zoomed', () => {
  assert.doesNotMatch(read('index.html'), /user-scalable|maximum-scale/);
});

test('no field loses its focus outline', () => {
  assert.doesNotMatch(read('style.css'), /outline\s*:\s*(none|0)\b/);
});
