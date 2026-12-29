'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

// A packed copy of the app keeps old flaws after they are fixed here.
// GitHub offers a zip of the current version by itself.
test('no zip is tracked in the repository', () => {
  const root = path.join(__dirname, '..');
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  assert.ok(tracked.includes('index.html'), 'git did not list the files of the app');
  assert.deepStrictEqual(tracked.filter(name => /\.zip$/i.test(name)), []);
});
