'use strict';
// Optional Mods tab: installing, updating and removing, against a fake GitHub
// and a temporary mods folder. File names contain the version, so a normal mod
// update arrives as a NEW file name replacing the old one.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const MODULE = path.join(__dirname, '..', 'optional.js');
const skip = fs.existsSync(MODULE) ? false : 'the Optional Mods tab is not in the app yet';
const optional = skip ? null : require(MODULE);

const cfg = { owner: 'o', repo: 'r', token: '' };
const blobSha = (b) => crypto.createHash('sha1').update('blob ' + b.length + '\0').update(b).digest('hex');

// repo: { "<file name>": "<contents>" } in optional-mods/26.3
function setup(t, repo) {
  const s = { repo, corrupt: false, ledger: {} };
  const modsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'optional-mods-'));
  const folder = { mcVersion: '26.3', modsDirName: 'mods-26.3', modsDir };
  const realFetch = global.fetch;
  global.fetch = async (url) => {
    const p = decodeURIComponent(new URL(url).pathname);
    if (p.endsWith('/optional-mods/26.3')) {
      return Response.json(Object.entries(s.repo).map(([name, body]) => ({
        type: 'file', name, path: 'optional-mods/26.3/' + name, size: body.length,
        sha: blobSha(Buffer.from(body)), download_url: 'https://raw.githubusercontent.com/o/r/HEAD/optional-mods/26.3/' + name
      })));
    }
    const name = path.posix.basename(p);
    if (!(name in s.repo)) return new Response('', { status: 404 });
    return new Response(s.repo[name] + (s.corrupt ? 'damage' : ''));
  };
  t.after(() => {
    global.fetch = realFetch;
    fs.rmSync(modsDir, { recursive: true, force: true });
  });
  return Object.assign(s, {
    modsDir,
    files: () => fs.readdirSync(modsDir).sort(),
    read: (name) => fs.readFileSync(path.join(modsDir, name), 'utf8'),
    list: async () => (await optional.listOptional(cfg, [folder], s.ledger))[0].mods,
    install: (name) => optional.installOptional(cfg, folder, name, s.ledger),
    remove: (name) => optional.removeOptional(folder, name, s.ledger)
  });
}

test('install, then remove', { skip }, async (t) => {
  const s = setup(t, { 'zoom-1.0.jar': 'v1' });
  assert.equal((await s.list())[0].status, 'available');
  await s.install('zoom-1.0.jar');
  assert.equal((await s.list())[0].status, 'installed');
  await s.remove('zoom-1.0.jar');
  assert.deepEqual(s.files(), []);
});

test('a new version with a new file name can be installed over the old one', { skip }, async (t) => {
  const s = setup(t, { 'zoom-1.0.jar': 'v1' });
  await s.install('zoom-1.0.jar');
  s.repo = { 'zoom-1.1.jar': 'v2' };
  const mod = (await s.list()).find((m) => m.name === 'zoom-1.1.jar');
  assert.equal(mod.status, 'update', 'the tab should offer Update');
  await s.install('zoom-1.1.jar');
  assert.deepEqual(s.files(), ['zoom-1.1.jar'], 'only the new version should be left');
  await s.remove('zoom-1.1.jar');
  assert.deepEqual(s.files(), []);
});

test('a damaged update keeps the old version', { skip }, async (t) => {
  const s = setup(t, { 'zoom-1.0.jar': 'v1' });
  await s.install('zoom-1.0.jar');
  s.repo = { 'zoom-1.1.jar': 'v2' };
  s.corrupt = true;
  await assert.rejects(s.install('zoom-1.1.jar'));
  assert.deepEqual(s.files(), ['zoom-1.0.jar']);
});

test('an update while Minecraft has the old jar open never leaves two versions', { skip }, async (t) => {
  const s = setup(t, { 'zoom-1.0.jar': 'v1' });
  await s.install('zoom-1.0.jar');
  s.repo = { 'zoom-1.1.jar': 'v2' };
  const old = path.join(s.modsDir, 'zoom-1.0.jar');
  for (const fn of ['unlinkSync', 'renameSync', 'rmSync']) {
    const real = fs[fn];
    t.mock.method(fs, fn, (p, ...rest) => {
      if (p === old) throw Object.assign(new Error('EBUSY: file in use'), { code: 'EBUSY' });
      return real.call(fs, p, ...rest);
    });
  }
  await s.install('zoom-1.1.jar').catch(() => {}); // refusing is fine
  assert.deepEqual(s.files(), ['zoom-1.0.jar']);
});

test('a mod dropped from the repo is still listed and removable', { skip }, async (t) => {
  const s = setup(t, { 'zoom-1.0.jar': 'v1' });
  await s.install('zoom-1.0.jar');
  s.repo = {};
  assert.ok((await s.list()).some((m) => m.name === 'zoom-1.0.jar'), 'an installed mod should stay in the list');
  await s.remove('zoom-1.0.jar');
  assert.deepEqual(s.files(), []);
});

test('mods the person added by hand are never replaced or removed', { skip }, async (t) => {
  const s = setup(t, { 'zoom-1.1.jar': 'v2' });
  fs.writeFileSync(path.join(s.modsDir, 'zoom-1.0.jar'), 'by hand');
  assert.equal((await s.list()).find((m) => m.name === 'zoom-1.1.jar').status, 'conflict');
  await assert.rejects(s.install('zoom-1.1.jar'));
  assert.throws(() => s.remove('zoom-1.0.jar'));
  assert.deepEqual(s.files(), ['zoom-1.0.jar']);
  assert.equal(s.read('zoom-1.0.jar'), 'by hand');
});

test('file names cannot escape the mods folder', { skip }, async (t) => {
  const s = setup(t, { 'zoom-1.0.jar': 'v1' });
  await assert.rejects(s.install('../zoom-1.0.jar'));
  assert.throws(() => s.remove('../zoom-1.0.jar'));
});
