'use strict';

// ---------------------------------------------------------------------------
// Optional mods.
//
// The repo's optional-mods/<minecraft version>/ folders hold jars people can
// add if they like but don't need to play. Unlike the release jars, nothing
// here is installed automatically: the Optional Mods tab lists them and the
// person picks.
//
// These jars are tracked in their own ledger (optional.json), separate from
// installed.json, so "Update Mods" never removes or replaces them, and they
// are never treated as required.
//
// Kept free of Electron so it can be exercised with plain Node.
// ---------------------------------------------------------------------------

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const OPTIONAL_DIR = 'optional-mods';
const SAFE_JAR = /^[A-Za-z0-9][A-Za-z0-9._+-]*\.jar$/;
const FILE_IN_USE = new Set(['EBUSY', 'EPERM', 'EACCES']);

function apiHeaders(token, accept) {
  const h = {
    'User-Agent': 'AresModsUpdater',
    'Accept': accept || 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  if (token) h['Authorization'] = 'Bearer ' + token;
  return h;
}

function contentsUrl(owner, repo, filePath) {
  const encoded = filePath.split('/').map(encodeURIComponent).join('/');
  return `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encoded}`;
}

// fetch() follows redirects and drops the Authorization header when a redirect
// leaves the original host, so a token never reaches a CDN.
async function fetchOk(url, headers) {
  const res = await fetch(url, { headers, redirect: 'follow' });
  if (!res.ok) {
    const err = new Error('GitHub returned HTTP ' + res.status + ' for ' + url);
    err.status = res.status;
    throw err;
  }
  return res;
}

// The jar's mod name without its version, to spot two copies of one mod.
// Same rule as the updater's own jarStem().
function jarStem(filename) {
  const base = filename.replace(/\.jar$/i, '');
  const m = base.match(/^(.*?)[-_.]v?\d/);
  return (m ? m[1] : base).toLowerCase();
}

// GitHub's file "sha" is the git blob hash: sha1("blob <size>\0" + bytes).
function gitBlobSha(buffer) {
  return crypto.createHash('sha1')
    .update('blob ' + buffer.length + '\0')
    .update(buffer)
    .digest('hex');
}

function cleanCell(text) {
  return String(text || '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // [label](link) -> label
    .replace(/[`*_]/g, '')
    .trim();
}

// Descriptions come from the version folder's README table:
//   | Jar | What it does | Also needs |
//   | `some-mod-1.0.jar` | Shows a minimap | Fabric API |
function parseReadme(markdown) {
  const out = new Map();
  for (const line of String(markdown || '').split(/\r?\n/)) {
    if (!line.trim().startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1);
    if (cells.length < 2) continue;
    const jar = (cells[0].match(/[A-Za-z0-9][A-Za-z0-9._+-]*\.jar/) || [])[0];
    if (!jar) continue;
    out.set(jar, { description: cleanCell(cells[1]), needs: cleanCell(cells[2]) });
  }
  return out;
}

// Jars listed in optional-mods/<mcVersion>/ (empty if the folder doesn't exist).
async function remoteJars(cfg, mcVersion) {
  const folder = OPTIONAL_DIR + '/' + mcVersion;
  let entries;
  try {
    const res = await fetchOk(contentsUrl(cfg.owner, cfg.repo, folder), apiHeaders(cfg.token));
    entries = await res.json();
  } catch (e) {
    if (e.status === 404) return { jars: [], readme: new Map() };
    throw e;
  }
  if (!Array.isArray(entries)) return { jars: [], readme: new Map() };

  let readme = new Map();
  const readmeEntry = entries.find((e) => e.type === 'file' && e.name.toLowerCase() === 'readme.md');
  if (readmeEntry) {
    try {
      const res = await fetchOk(contentsUrl(cfg.owner, cfg.repo, readmeEntry.path),
        apiHeaders(cfg.token, 'application/vnd.github.raw'));
      readme = parseReadme(await res.text());
    } catch (_) { /* descriptions are a nicety */ }
  }

  const jars = entries
    .filter((e) => e.type === 'file' && SAFE_JAR.test(e.name))
    .map((e) => ({ name: e.name, path: e.path, size: e.size, sha: e.sha, downloadUrl: e.download_url }));
  return { jars, readme };
}

function jarsIn(dir) {
  try {
    return fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.jar'));
  } catch (_) {
    return [];
  }
}

// Status of one optional jar in one mods folder:
//   available  - not installed; can install
//   installed  - installed by this tab and current
//   update     - installed by this tab, but the repo has a newer file. Either
//                the same name with new bytes, or a new file name (new version)
//                replacing older jars listed in `replaces`.
//   present    - the same file is already there but wasn't added by this tab
//   conflict   - another version of the same mod, not added by this tab, is
//                already in the folder
//   orphan     - (from listOptional only) added by this tab but no longer
//                shared in the repo; can still be removed
function statusFor(jar, folder, ledgerForFolder, present) {
  const mine = ledgerForFolder[jar.name];
  const exists = present.includes(jar.name);
  if (mine && exists) return { status: mine.sha === jar.sha ? 'installed' : 'update' };
  if (exists) return { status: 'present' };
  const stem = jarStem(jar.name);
  const clashes = present.filter((f) => f !== jar.name && jarStem(f) === stem);
  const notMine = clashes.find((f) => !ledgerForFolder[f]);
  if (notMine) return { status: 'conflict', conflictWith: notMine };
  if (clashes.length) return { status: 'update', replaces: clashes };
  return { status: 'available' };
}

// folders: [{ mcVersion, modsDirName, modsDir }] -- one per Minecraft version.
async function listOptional(cfg, folders, ledger) {
  const out = [];
  for (const folder of folders) {
    const { jars, readme } = await remoteJars(cfg, folder.mcVersion);
    const mine = ledger[folder.modsDirName] || {};
    const present = jarsIn(folder.modsDir);
    const mods = jars.map((jar) => Object.assign(
      {
        name: jar.name,
        size: jar.size,
        description: (readme.get(jar.name) || {}).description || '',
        needs: (readme.get(jar.name) || {}).needs || ''
      },
      statusFor(jar, folder, mine, present)));

    // Jars this tab added that the repo no longer shares (and that no listed
    // update is about to replace) still need a Remove button.
    const shared = new Set(jars.map((j) => j.name));
    const replaced = new Set(mods.flatMap((m) => m.replaces || []));
    for (const name of Object.keys(mine).sort()) {
      if (shared.has(name) || replaced.has(name) || !present.includes(name)) continue;
      let size = 0;
      try { size = fs.statSync(path.join(folder.modsDir, name)).size; } catch (_) { /* ignore */ }
      mods.push({ name, size, description: '', needs: '', status: 'orphan' });
    }

    out.push({ minecraft: folder.mcVersion, modsDir: folder.modsDirName, mods });
  }
  return out;
}

// Install or update one optional jar. The listing is fetched again here rather
// than trusting anything from the window, and the download must match the
// git hash GitHub reports for that file.
async function installOptional(cfg, folder, name, ledger) {
  if (!SAFE_JAR.test(name)) throw new Error('Not a mod file name: ' + name);
  const { jars } = await remoteJars(cfg, folder.mcVersion);
  const jar = jars.find((j) => j.name === name);
  if (!jar) throw new Error(name + ' is no longer in the optional mods for ' + folder.mcVersion + '.');

  const mine = ledger[folder.modsDirName] || (ledger[folder.modsDirName] = {});
  const present = jarsIn(folder.modsDir);
  const { status, conflictWith, replaces = [] } = statusFor(jar, folder, mine, present);
  if (status === 'conflict') {
    throw new Error('You already have ' + conflictWith + ', another version of this mod. Two copies stop Minecraft from starting.');
  }
  if (status === 'installed') return { action: 'up-to-date' };

  // Public repos: the raw file URL. Private repos: the API, which accepts the token.
  const res = cfg.token
    ? await fetchOk(contentsUrl(cfg.owner, cfg.repo, jar.path), apiHeaders(cfg.token, 'application/vnd.github.raw'))
    : await fetchOk(jar.downloadUrl, { 'User-Agent': 'AresModsUpdater' });
  const bytes = Buffer.from(await res.arrayBuffer());
  if (gitBlobSha(bytes) !== jar.sha) {
    throw new Error('The download of ' + name + ' was damaged. Try again.');
  }

  fs.mkdirSync(folder.modsDir, { recursive: true });
  const dest = path.join(folder.modsDir, name);
  const tmp = dest + '.part';
  fs.writeFileSync(tmp, bytes);

  // A new version with a new file name: move the old jars out of the way
  // first (Minecraft only loads *.jar), so the folder never ends up holding
  // two copies. If any of them is locked, put everything back and stop.
  const movedAside = [];
  const undo = () => {
    for (const m of movedAside.reverse()) {
      try { fs.renameSync(m.aside, m.file); } catch (_) { /* best effort */ }
    }
    try { fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
  };
  try {
    for (const old of replaces) {
      const file = path.join(folder.modsDir, old);
      const aside = file + '.old';
      fs.renameSync(file, aside);
      movedAside.push({ file, aside });
    }
    fs.renameSync(tmp, dest);
  } catch (e) {
    undo();
    if (FILE_IN_USE.has(e.code)) throw new Error('Close Minecraft first, then try again.');
    throw e;
  }
  for (const m of movedAside) {
    try { fs.unlinkSync(m.aside); } catch (_) { /* harmless leftover: not a .jar */ }
  }
  for (const old of replaces) delete mine[old];
  mine[name] = { sha: jar.sha, installedAt: new Date().toISOString() };
  return { action: status === 'update' ? 'updated' : 'installed', replaced: replaces };
}

// Remove a jar this tab installed. Files it didn't install are never touched.
function removeOptional(folder, name, ledger) {
  const mine = ledger[folder.modsDirName] || {};
  if (!SAFE_JAR.test(name) || !mine[name]) {
    throw new Error(name + " wasn't added from Optional Mods, so it's left alone.");
  }
  const file = path.join(folder.modsDir, name);
  try {
    fs.unlinkSync(file);
  } catch (e) {
    if (e.code !== 'ENOENT') {
      if (FILE_IN_USE.has(e.code)) throw new Error('Close Minecraft first, then try again.');
      throw e;
    }
  }
  delete mine[name];
  return { action: 'removed' };
}

module.exports = {
  OPTIONAL_DIR,
  listOptional,
  installOptional,
  removeOptional,
  parseReadme,
  gitBlobSha,
  jarStem
};
