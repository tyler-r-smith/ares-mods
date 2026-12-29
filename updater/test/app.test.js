'use strict';
// The packaged app only contains what package.json "build.files" lists. A file
// that is required but not listed works from source and crashes once installed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const listed = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).build.files;
const isListed = (f) => listed.some((p) => p === f || (p.endsWith('/**/*') && f.startsWith(p.slice(0, -4))));

test('every file the app loads is packaged', () => {
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    assert.ok(isListed(file), file + ' is used by the app but missing from build.files in package.json');
    if (!file.endsWith('.js')) return;
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    for (const m of src.matchAll(/require\(['"](\.{1,2}\/[^'"]+)['"]\)/g)) {
      const full = require.resolve(path.join(ROOT, path.dirname(file), m[1]));
      visit(path.relative(ROOT, full).split(path.sep).join('/'));
    }
  };
  ['main.js', 'preload.js', 'config.default.json', 'renderer/index.html', 'renderer/renderer.js'].forEach(visit);
});

test('app scripts have no syntax errors', () => {
  const scripts = fs.readdirSync(ROOT).filter((f) => f.endsWith('.js')).concat('renderer/renderer.js');
  for (const f of scripts) execFileSync(process.execPath, ['--check', path.join(ROOT, f)], { stdio: 'pipe' });
});
