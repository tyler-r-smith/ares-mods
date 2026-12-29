'use strict';

const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const https = require('https');
const crypto = require('crypto');
const { execFile } = require('child_process');
const optional = require('./optional');

// ---------------------------------------------------------------------------
// Config + small state files (live in the app's per-user data dir).
// ---------------------------------------------------------------------------

function userDataPath(name) {
  return path.join(app.getPath('userData'), name);
}

// Where the official launcher keeps the game: ~/Library/Application Support/
// minecraft on macOS, %APPDATA%\.minecraft on Windows, ~/.minecraft elsewhere.
function defaultModsDir() {
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'minecraft', 'mods');
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, '.minecraft', 'mods');
  }
  return path.join(os.homedir(), '.minecraft', 'mods');
}

function loadConfig() {
  const defaults = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.default.json'), 'utf8'));
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(userDataPath('config.json'), 'utf8'));
  } catch (_) { /* first run */ }
  const cfg = Object.assign({}, defaults, saved);
  delete cfg['//'];
  delete cfg['//token'];
  delete cfg['//modsDir'];
  return cfg;
}

function saveConfig(cfg) {
  fs.writeFileSync(userDataPath('config.json'), JSON.stringify(cfg, null, 2));
}

function loadInstalled() {
  // { "<modsFolderName>": { "<jar>": { key, updatedAt } } }. Older app versions
  // kept one flat { "<jar>": {...} } map for the single mods folder; treat that
  // shape as the "mods" folder so nothing already installed is forgotten.
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(userDataPath('installed.json'), 'utf8'));
  } catch (_) { /* nothing installed yet */ }
  if (!raw || typeof raw !== 'object') return {};
  const flat = Object.values(raw).some((v) => v && typeof v === 'object' && typeof v.key === 'string');
  return flat ? { mods: raw } : raw;
}

function saveInstalled(map) {
  fs.writeFileSync(userDataPath('installed.json'), JSON.stringify(map, null, 2));
}

function resolveModsDir(cfg) {
  return cfg.modsDir && cfg.modsDir.trim() ? cfg.modsDir.trim() : defaultModsDir();
}

// ---------------------------------------------------------------------------
// Networking (Node built-ins only — no runtime dependencies).
// ---------------------------------------------------------------------------

function ghHeaders(token) {
  const h = {
    'User-Agent': 'AresModsUpdater',
    'Accept': 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  if (token) h['Authorization'] = 'Bearer ' + token;
  return h;
}

function getJson(url, headers, hops = 0) {
  return new Promise((resolve, reject) => {
    if (hops > 5) return reject(new Error('Too many redirects from GitHub.'));
    https.get(url, { headers }, (res) => {
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, url).toString();
        return resolve(getJson(next, headers, hops + 1));
      }
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        if (res.statusCode === 200) {
          try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
        } else if (res.statusCode === 404) {
          reject(new Error('No releases found (or repo/owner is wrong, or the repo is private and needs a token).'));
        } else {
          reject(new Error('GitHub returned HTTP ' + res.statusCode + '. ' + body.slice(0, 200)));
        }
      });
    }).on('error', reject);
  });
}

// Download a URL to a file, following redirects. Only forwards the GitHub
// Authorization header to github.com hosts — the redirect target (S3/codeload)
// must NOT receive it or it rejects the request.
function download(url, dest, token, onProgress, hops = 0) {
  return new Promise((resolve, reject) => {
    if (hops > 8) return reject(new Error('Too many redirects'));
    const isGitHub = /(^|\.)github\.com$/.test(new URL(url).hostname) ||
                     new URL(url).hostname === 'api.github.com';
    const headers = { 'User-Agent': 'AresModsUpdater', 'Accept': 'application/octet-stream' };
    if (token && isGitHub) headers['Authorization'] = 'Bearer ' + token;

    https.get(url, { headers }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, url).toString();
        return resolve(download(next, dest, token, onProgress, hops + 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('Download failed: HTTP ' + res.statusCode));
      }
      const total = parseInt(res.headers['content-length'] || '0', 10);
      let got = 0;
      const tmp = dest + '.part';
      const out = fs.createWriteStream(tmp);
      res.on('data', (c) => {
        got += c.length;
        if (total && onProgress) onProgress(got / total);
      });
      res.pipe(out);
      out.on('finish', () => out.close(() => {
        // Windows refuses to replace a jar the running game has open; hand that
        // to the caller instead of throwing inside a stream callback.
        try { fs.renameSync(tmp, dest); } catch (e) { return reject(e); }
        resolve();
      }));
      out.on('error', reject);
    }).on('error', reject);
  });
}

// ---------------------------------------------------------------------------
// Fabric Loader install / update.
//
// This does what the official Fabric installer's "client" mode does, without
// needing Java: ask meta.fabricmc.net for the loader profile, write it into
// versions/, and point a launcher profile at it. Nothing is compiled or
// patched. The libraries listed in that profile are downloaded by the
// Minecraft launcher itself, not by us.
// ---------------------------------------------------------------------------

const FABRIC_META = 'https://meta.fabricmc.net/v2';

// The mods dir is <minecraft>/mods, so the install root is its parent. Deriving
// it this way keeps a custom modsDir and the Fabric install pointing at the
// same Minecraft folder.
function minecraftDir(cfg) {
  return path.dirname(resolveModsDir(cfg));
}

// The launcher rewrites launcher_profiles.json when it quits, silently undoing
// our edit. Detect it so we can refuse rather than appear to succeed.
//
// macOS: match on the full path, not the process name: the Minecraft launcher's
// executable is called "launcher" (Minecraft.app/Contents/MacOS/launcher), so
// matching "Minecraft" never fires and matching "launcher" would collide with
// unrelated processes.
//
// Windows: the standalone launcher runs as MinecraftLauncher.exe and the
// Microsoft Store one starts from Minecraft.exe. The game itself is javaw.exe
// and Bedrock is Minecraft.Windows.exe, so neither is mistaken for the launcher.
const WINDOWS_LAUNCHER_IMAGES = ['"minecraftlauncher.exe"', '"minecraft.exe"'];

function isLauncherRunning() {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      execFile('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
        const list = String(stdout || '').toLowerCase();
        resolve(!err && WINDOWS_LAUNCHER_IMAGES.some((image) => list.includes(image)));
      });
      return;
    }
    if (process.platform !== 'darwin') return resolve(false);
    execFile('pgrep', ['-f', 'Minecraft\\.app/Contents/MacOS/launcher'], (err, stdout) =>
      resolve(!err && String(stdout).trim().length > 0));
  });
}

// The launcher's profile list. macOS and the standalone Windows launcher use
// launcher_profiles.json; the Microsoft Store launcher on Windows reads
// launcher_profiles_microsoft_store.json from the same folder. A machine can
// have both, so the Fabric profile goes into every one that exists.
const PROFILE_FILES = ['launcher_profiles.json', 'launcher_profiles_microsoft_store.json'];

function launcherProfileFiles(mcDir) {
  return PROFILE_FILES.map((f) => path.join(mcDir, f)).filter((p) => fs.existsSync(p));
}

async function latestStableLoader(mcVersion) {
  const list = await getJson(FABRIC_META + '/versions/loader/' + encodeURIComponent(mcVersion), {});
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error('Fabric has no builds for Minecraft ' + mcVersion + '.');
  }
  const stable = list.find((e) => e.loader && e.loader.stable);
  return (stable || list[0]).loader.version;
}

// What the Minecraft launcher itself puts on a fresh profile. Used only when a
// profile we create has nothing to inherit, so adding our one flag never
// silently drops the launcher's memory settings.
const LAUNCHER_DEFAULT_JAVA_ARGS =
  '-Xmx2G -XX:+UnlockExperimentalVMOptions -XX:+UseG1GC -XX:G1NewSizePercent=20 ' +
  '-XX:G1ReservePercent=20 -XX:MaxGCPauseMillis=50 -XX:G1HeapRegionSize=32M';
const MODS_FOLDER_FLAG = /-Dfabric\.modsFolder=\S+/g;

// Fabric reads every jar in ONE folder, so two Minecraft versions cannot share
// "mods" -- the 26.2 and 26.3 builds of the same mod would both load and the
// game would refuse to start. Each extra version gets its own folder, and its
// launcher profile is told where via Fabric Loader's own fabric.modsFolder
// property (relative to the Minecraft folder). The plain "mods" folder needs no
// flag, which keeps existing single-version installs exactly as they were.
function javaArgsFor(existingArgs, modsDirName) {
  let args = String(existingArgs || LAUNCHER_DEFAULT_JAVA_ARGS)
    .replace(MODS_FOLDER_FLAG, '').replace(/\s+/g, ' ').trim();
  if (modsDirName !== 'mods') args = (args + ' -Dfabric.modsFolder=' + modsDirName).trim();
  return args;
}

async function syncFabric(cfg, send, mcVersion, modsDirName) {
  const mcDir = minecraftDir(cfg);
  const profilePaths = launcherProfileFiles(mcDir);
  const label = 'Fabric Loader (' + mcVersion + ')';

  // No launcher_profiles.json means the Minecraft launcher has never run here.
  // Creating one ourselves would be guessing at the launcher's own format, so
  // say so plainly instead.
  if (profilePaths.length === 0) {
    return { name: label, action: 'needs-minecraft', version: mcVersion };
  }
  if (await isLauncherRunning()) {
    return { name: label, action: 'launcher-open', version: mcVersion };
  }

  send('sync-status', { state: 'checking', message: 'Checking Fabric Loader for ' + mcVersion + '…' });
  const loaderVersion = await latestStableLoader(mcVersion);
  const versionId = 'fabric-loader-' + loaderVersion + '-' + mcVersion;
  const versionDir = path.join(mcDir, 'versions', versionId);
  const jsonPath = path.join(versionDir, versionId + '.json');
  const jarPath = path.join(versionDir, versionId + '.jar');

  let action = 'up-to-date';

  if (!fs.existsSync(jsonPath)) {
    send('sync-status', {
      state: 'downloading',
      message: 'Installing Fabric Loader ' + loaderVersion + ' for ' + mcVersion + '…'
    });
    const profile = await getJson(
      FABRIC_META + '/versions/loader/' + encodeURIComponent(mcVersion) +
      '/' + encodeURIComponent(loaderVersion) + '/profile/json', {});
    fs.mkdirSync(versionDir, { recursive: true });
    fs.writeFileSync(jsonPath, JSON.stringify(profile, null, 2));
    action = 'installed';
  }

  // A jar must sit next to the json. Because the profile uses "inheritsFrom"
  // it is never actually read, so the official installer writes an empty file;
  // a copy of the vanilla jar (what a real install ends up with) also works.
  if (!fs.existsSync(jarPath)) {
    const vanillaJar = path.join(mcDir, 'versions', mcVersion, mcVersion + '.jar');
    try {
      if (fs.existsSync(vanillaJar)) fs.copyFileSync(vanillaJar, jarPath);
      else fs.writeFileSync(jarPath, '');
    } catch (_) {
      fs.writeFileSync(jarPath, '');
    }
  }

  // Point a launcher profile at it, in every profile list this machine has.
  let written = 0;
  for (const profilesPath of profilePaths) {
    const outcome = writeFabricProfile(profilesPath, mcVersion, versionId, modsDirName);
    if (outcome === 'unreadable') continue;
    written++;
    if (outcome === 'changed' && action === 'up-to-date') action = 'updated';
  }
  if (written === 0) return { name: label, action: 'profiles-unreadable', version: mcVersion };

  return { name: label + ' ' + loaderVersion, action, version: mcVersion };
}

// Add or refresh our profile in one launcher profile list. This is the user's
// own launcher config, so merge into it -- never rewrite it wholesale -- and
// leave alone a file we failed to parse.
function writeFabricProfile(profilesPath, mcVersion, versionId, modsDirName) {
  let profiles;
  try {
    profiles = JSON.parse(fs.readFileSync(profilesPath, 'utf8'));
  } catch (_) {
    return 'unreadable';
  }
  if (!profiles || typeof profiles !== 'object') return 'unreadable';
  if (!profiles.profiles || typeof profiles.profiles !== 'object') profiles.profiles = {};

  const profileKey = 'fabric-loader-' + mcVersion;
  const existing = profiles.profiles[profileKey] || {};
  // A brand-new profile inherits the JVM settings of whichever fabric-loader-*
  // profile the person already has, so memory tuning carries across versions.
  const sibling = Object.keys(profiles.profiles)
    .filter((k) => k.startsWith('fabric-loader-') && profiles.profiles[k].javaArgs)
    .map((k) => profiles.profiles[k].javaArgs)[0];
  const javaArgs = javaArgsFor(existing.javaArgs || sibling, modsDirName);
  const changed = existing.lastVersionId !== versionId || existing.javaArgs !== javaArgs;

  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  profiles.profiles[profileKey] = Object.assign(
    { created: now, icon: 'Grass', name: profileKey, type: 'custom' },
    existing,
    { lastVersionId: versionId, lastUsed: now, javaArgs }
  );

  const backup = profilesPath + '.ares-backup';
  if (!fs.existsSync(backup)) fs.copyFileSync(profilesPath, backup);
  fs.writeFileSync(profilesPath, JSON.stringify(profiles, null, 2));
  return changed ? 'changed' : 'same';
}

// ---------------------------------------------------------------------------
// Core sync logic.
// ---------------------------------------------------------------------------

function assetKey(asset) {
  return asset.id + ':' + asset.updated_at + ':' + asset.size;
}

// ---------------------------------------------------------------------------
// Modrinth-hosted mods.
//
// Some mods we want (Axiom) are All Rights Reserved, so we are NOT allowed to
// re-host their jars in our own GitHub release the way we do for our own mods.
// Instead we resolve the right build from Modrinth and download it from their
// CDN — same result for the family, no redistribution on our side.
// ---------------------------------------------------------------------------

const MODRINTH_API = 'https://api.modrinth.com/v2';
const MODRINTH_UA = 'AresModsUpdater (github.com/tyler-r-smith/ares-mods)';

function sha512File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha512');
    fs.createReadStream(file)
      .on('data', (d) => h.update(d))
      .on('end', () => resolve(h.digest('hex')))
      .on('error', reject);
  });
}

async function resolveModrinthMods(cfg, mcVersion, send) {
  const slugs = (Array.isArray(cfg.modrinthMods) ? cfg.modrinthMods : []).filter(Boolean);
  const out = [];

  for (const slug of slugs) {
    send('sync-status', { state: 'checking', message: 'Checking ' + slug + ' on Modrinth…' });
    const query =
      '?game_versions=' + encodeURIComponent(JSON.stringify([mcVersion])) +
      '&loaders=' + encodeURIComponent(JSON.stringify(['fabric']));
    let versions;
    try {
      versions = await getJson(
        MODRINTH_API + '/project/' + encodeURIComponent(slug) + '/version' + query,
        { 'User-Agent': MODRINTH_UA });
    } catch (e) {
      out.push({ slug, problem: 'unreachable' });
      continue;
    }
    if (!Array.isArray(versions) || versions.length === 0) {
      // The mod exists but has no build for this Minecraft version yet. This is
      // normal right after a Minecraft update, so report it rather than fail.
      out.push({ slug, problem: 'no-build' });
      continue;
    }
    // Modrinth returns newest first; prefer a stable release over beta/alpha.
    const v = versions.find((x) => x.version_type === 'release') || versions[0];
    const file = (v.files || []).find((f) => f.primary) || (v.files || [])[0];
    if (!file) {
      out.push({ slug, problem: 'no-build' });
      continue;
    }
    out.push({
      slug,
      name: file.filename,
      url: file.url,
      key: 'modrinth:' + v.id + ':' + file.size,
      sha512: (file.hashes || {}).sha512 || null
    });
  }
  return out;
}

// The name of a mod with its version stripped off, used to spot two jars of the
// same mod. "fabric-api-0.155.2+26.2.jar" -> "fabric-api", "randomclock-1.0.0.jar"
// -> "randomclock". Cuts at the first separator that is followed by a digit.
function jarStem(filename) {
  const base = filename.replace(/\.jar$/i, '');
  const m = base.match(/^(.*?)[-_.]v?\d/);
  return (m ? m[1] : base).toLowerCase();
}

// ---------------------------------------------------------------------------
// Release manifest.
//
// A release may attach "ares-mods.json" describing one or more Minecraft
// versions, each with its own mods folder and the jars that belong in it:
//
//   { "versions": [
//       { "minecraft": "26.2", "modsDir": "mods",      "jars": ["randomclock-1.11.0.jar", ...] },
//       { "minecraft": "26.3", "modsDir": "mods-26.3", "release": "mods-26.3",
//         "jars": ["randomclock-1.11.1.jar", ...] } ] }
//
// That lets the servers move to a new Minecraft version one at a time while
// every family machine already has a working profile for both. A release
// without a manifest behaves as before: one version (from config) and every
// attached jar into "mods".
//
// "release" names ANOTHER release tag (normally a pre-release) whose jars this
// version uses. Apps older than 1.2.0 ignore the manifest and copy every jar on
// the *latest* release into "mods" -- so keeping the extra version's jars on a
// pre-release, which GitHub never reports as latest, means an old app sees only
// the jars it can use and keeps working until it is updated.
// ---------------------------------------------------------------------------

const MANIFEST_NAME = 'ares-mods.json';

async function loadManifest(release, token) {
  const asset = (release.assets || []).find((a) => a.name === MANIFEST_NAME);
  if (!asset) return null;
  const tmp = userDataPath('manifest-' + release.id + '.json');
  await download(asset.browser_download_url, tmp, token, () => {}, 0);
  const text = fs.readFileSync(tmp, 'utf8');
  try { fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
  const m = JSON.parse(text);
  if (!m || !Array.isArray(m.versions) || m.versions.length === 0) {
    throw new Error('The release manifest ' + MANIFEST_NAME + ' has no "versions" list.');
  }
  return m;
}

function safeFolderName(name) {
  const n = String(name || 'mods').trim();
  if (!/^[A-Za-z0-9._-]+$/.test(n) || n === '.' || n === '..') {
    throw new Error('Bad mods folder name in the release manifest: "' + n + '"');
  }
  return n;
}

// Jars attached to a release other than the latest one, by tag.
async function jarsOnRelease(cfg, tag) {
  const url = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/releases/tags/${encodeURIComponent(tag)}`;
  const release = await getJson(url, ghHeaders(cfg.token));
  return (release.assets || []).filter((a) => a.name.toLowerCase().endsWith('.jar'));
}

// One entry per Minecraft version to set up: which Fabric to install, which
// folder to fill, and which jars go there. `jarsForTag` resolves a version's
// "release" tag to that release's jar assets.
async function syncTargets(cfg, manifest, jarAssets, jarsForTag) {
  const baseModsDir = resolveModsDir(cfg);
  const mcDir = path.dirname(baseModsDir);
  if (!manifest) {
    return [{
      mcVersion: String(cfg.mcVersion || '26.2').trim(),
      modsDirName: 'mods',
      modsDir: baseModsDir,
      assets: jarAssets,
      missing: []
    }];
  }
  const out = [];
  for (const v of manifest.versions) {
    const mcVersion = String(v.minecraft || '').trim();
    if (!mcVersion) continue;
    const modsDirName = safeFolderName(v.modsDir || 'mods');
    const names = Array.isArray(v.jars) ? v.jars : [];
    const pool = v.release ? await jarsForTag(cfg, String(v.release)) : jarAssets;
    const byName = new Map(pool.map((a) => [a.name, a]));
    out.push({
      mcVersion,
      modsDirName,
      modsDir: modsDirName === 'mods' ? baseModsDir : path.join(mcDir, modsDirName),
      assets: names.map((n) => byName.get(n)).filter(Boolean),
      missing: names.filter((n) => !byName.has(n))
    });
  }
  return out;
}

const FABRIC_TROUBLE_ACTIONS = new Set(['needs-minecraft', 'launcher-open', 'profiles-unreadable', 'failed']);

// What Windows answers when a file is open in another program (the game).
const FILE_IN_USE = new Set(['EBUSY', 'EPERM', 'EACCES']);

async function syncMods(win) {
  const cfg = loadConfig();
  const send = (channel, payload) => win && win.webContents.send(channel, payload);

  send('sync-status', { state: 'checking', message: 'Checking GitHub for the latest release…' });

  if (!cfg.owner || cfg.owner.startsWith('CHANGE_ME') || !cfg.repo || cfg.repo.startsWith('CHANGE_ME')) {
    throw new Error('Set the GitHub owner and repo in Settings first.');
  }

  const url = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/releases/latest`;
  const release = await getJson(url, ghHeaders(cfg.token));
  const jarAssets = (release.assets || []).filter((a) => a.name.toLowerCase().endsWith('.jar'));

  if (jarAssets.length === 0) {
    throw new Error('The latest release "' + (release.tag_name || '?') + '" has no .jar files attached.');
  }

  const manifest = await loadManifest(release, cfg.token);
  const targets = await syncTargets(cfg, manifest, jarAssets, jarsOnRelease);
  const installedAll = loadInstalled();
  const results = [];
  const fabricResults = [];

  for (const target of targets) {
    const { mcVersion, modsDirName, modsDir } = target;
    const tag = (r) => Object.assign(r, { version: mcVersion });
    fs.mkdirSync(modsDir, { recursive: true });

    for (const name of target.missing) results.push(tag({ name, action: 'missing-asset' }));

    // Fabric first -- the mods do nothing without it. A Fabric failure is
    // reported but never blocks the mod sync, which is this app's real job.
    if (cfg.installFabric !== false) {
      let fabricResult;
      try {
        fabricResult = await syncFabric(cfg, send, mcVersion, modsDirName);
      } catch (e) {
        fabricResult = { name: 'Fabric Loader (' + mcVersion + ')', action: 'failed', error: e.message || String(e), version: mcVersion };
      }
      fabricResults.push(fabricResult);
      results.push(fabricResult);
    }

    const installed = installedAll[modsDirName] || (installedAll[modsDirName] = {});

    // Everything that should end up in this mods folder: jars from our own
    // GitHub release, plus mods pulled straight from Modrinth because we may
    // not re-host them. Keep it as ONE list so removal, collision handling and
    // installing all agree on what "wanted" means -- otherwise the removal pass
    // below would delete the Modrinth mods on every run for not being release
    // assets.
    const wanted = target.assets.map((a) => ({
      name: a.name,
      url: a.browser_download_url,
      key: assetKey(a),
      updatedAt: a.updated_at,
      sha512: null
    }));

    for (const m of await resolveModrinthMods(cfg, mcVersion, send)) {
      if (m.problem) {
        results.push(tag({ name: m.slug, action: m.problem }));
        continue;
      }
      wanted.push({ name: m.name, url: m.url, key: m.key, updatedAt: null, sha512: m.sha512 });
    }

    const targetNames = new Set(wanted.map((w) => w.name));

    // 1) Remove jars this app installed that are no longer in the release
    //    (e.g. an old version after a version bump). Never touches files we
    //    didn't install ourselves.
    //
    //    Windows will not delete or replace a jar the running game has open.
    //    When that happens the folder is left exactly as it was (and the jar
    //    stays in our ledger) so the next Update can finish the job; carrying
    //    on would leave two versions of a mod side by side, which Fabric
    //    refuses to start with.
    let inUse = false;
    for (const name of Object.keys(installed)) {
      if (targetNames.has(name)) continue;
      const p = path.join(modsDir, name);
      try { fs.unlinkSync(p); } catch (_) { /* gone already, or locked */ }
      if (fs.existsSync(p)) {
        results.push(tag({ name, action: 'in-use' }));
        inUse = true;
        break;
      }
      delete installed[name];
      results.push(tag({ name, action: 'removed' }));
    }
    if (inUse) {
      saveInstalled(installedAll);
      continue;
    }

    // 1.5) Set aside hand-installed copies of mods we're about to install.
    //      Fabric refuses to launch when two jars declare the same mod id, so a
    //      manually-added "fabric-api-0.155.1.jar" alongside our 0.155.2 would
    //      break the game. These aren't ours, so we never delete them — they move
    //      to a "mods-backup" folder next to mods/, where Fabric won't read them.
    const backupDir = path.join(path.dirname(modsDir), modsDirName + '-backup');
    const targetStems = new Set(wanted.map((w) => jarStem(w.name)));
    let presentJars = [];
    try {
      presentJars = fs.readdirSync(modsDir).filter((f) => f.toLowerCase().endsWith('.jar'));
    } catch (_) { /* ignore */ }

    for (const name of presentJars) {
      if (installed[name] || targetNames.has(name)) continue; // ours, or overwritten below
      if (!targetStems.has(jarStem(name))) continue;          // someone else's mod — leave it
      try {
        fs.mkdirSync(backupDir, { recursive: true });
        fs.renameSync(path.join(modsDir, name), path.join(backupDir, name));
        results.push(tag({ name, action: 'set-aside' }));
      } catch (e) {
        if (!FILE_IN_USE.has(e.code)) continue;
        results.push(tag({ name, action: 'in-use' }));
        inUse = true;
        break;
      }
    }
    if (inUse) {
      saveInstalled(installedAll);
      continue;
    }

    // 2) Install or update everything we want, from either source.
    for (const item of wanted) {
      const dest = path.join(modsDir, item.name);
      const current = installed[item.name];
      const upToDate = current && current.key === item.key && fs.existsSync(dest);
      if (upToDate) {
        results.push(tag({ name: item.name, action: 'up-to-date' }));
        continue;
      }
      send('sync-status', { state: 'downloading', message: 'Downloading ' + item.name + ' (' + mcVersion + ')…' });
      try {
        await download(
          item.url,
          dest,
          cfg.token,
          (frac) => send('sync-progress', { name: item.name, frac }),
          0
        );
      } catch (e) {
        // Same jar name, new build, and the game has the old one open: keep the
        // old one and say so. Anything else is a real failure.
        if (!FILE_IN_USE.has(e.code)) throw e;
        try { fs.unlinkSync(dest + '.part'); } catch (_) { /* ignore */ }
        results.push(tag({ name: item.name, action: 'in-use' }));
        continue;
      }

      // Third-party downloads publish a hash -- check it, and never keep a file
      // that doesn't match.
      if (item.sha512) {
        const got = await sha512File(dest);
        if (got !== item.sha512) {
          try { fs.unlinkSync(dest); } catch (_) { /* ignore */ }
          results.push(tag({ name: item.name, action: 'bad-download' }));
          continue;
        }
      }

      installed[item.name] = { key: item.key, updatedAt: item.updatedAt };
      results.push(tag({ name: item.name, action: current ? 'updated' : 'installed' }));
    }

    saveInstalled(installedAll);
  }

  // The renderer shows one Fabric warning; surface the first real problem.
  const fabric = fabricResults.find((r) => FABRIC_TROUBLE_ACTIONS.has(r.action)) || fabricResults[0] || null;

  return {
    tag: release.tag_name,
    releaseName: release.name,
    modsDir: targets[0].modsDir,
    versions: targets.map((t) => ({ minecraft: t.mcVersion, modsDir: t.modsDirName })),
    results,
    fabric,
    installed: installedNames(installedAll)
  };
}

// Flat, display-friendly list of everything this app has installed, newest
// Minecraft version folder last.
function installedNames(installedAll) {
  const out = [];
  for (const folder of Object.keys(installedAll).sort()) {
    for (const name of Object.keys(installedAll[folder]).sort()) {
      out.push({ name, folder });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Optional mods (the Optional Mods tab). The logic lives in optional.js; this
// works out which Minecraft versions and mods folders apply, the same way a
// sync does, and keeps the tab's own ledger. That ledger is separate from
// installed.json, so syncMods() never removes or replaces optional jars.
// ---------------------------------------------------------------------------

function loadOptionalLedger() {
  try {
    const raw = JSON.parse(fs.readFileSync(userDataPath('optional.json'), 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch (_) {
    return {};
  }
}

function saveOptionalLedger(ledger) {
  fs.writeFileSync(userDataPath('optional.json'), JSON.stringify(ledger, null, 2));
}

// One entry per Minecraft version the latest release sets up (from its
// ares-mods.json), or the configured version when there is no manifest.
async function optionalFolders(cfg) {
  const baseModsDir = resolveModsDir(cfg);
  const mcDir = path.dirname(baseModsDir);
  const url = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/releases/latest`;
  let manifest = null;
  try {
    const release = await getJson(url, ghHeaders(cfg.token));
    manifest = await loadManifest(release, cfg.token);
  } catch (_) { /* no release yet: fall back to the configured version */ }
  if (!manifest) {
    return [{ mcVersion: String(cfg.mcVersion || '26.2').trim(), modsDirName: 'mods', modsDir: baseModsDir }];
  }
  return manifest.versions
    .filter((v) => String(v.minecraft || '').trim())
    .map((v) => {
      const modsDirName = safeFolderName(v.modsDir || 'mods');
      return {
        mcVersion: String(v.minecraft).trim(),
        modsDirName,
        modsDir: modsDirName === 'mods' ? baseModsDir : path.join(mcDir, modsDirName)
      };
    });
}

let lastOptionalFolders = null;

async function optionalFolderFor(cfg, minecraft) {
  if (!lastOptionalFolders) lastOptionalFolders = await optionalFolders(cfg);
  const folder = lastOptionalFolders.find((f) => f.mcVersion === minecraft);
  if (!folder) throw new Error('Minecraft ' + minecraft + ' is not set up by this app.');
  return folder;
}

// ---------------------------------------------------------------------------
// Updating this app itself.
//
// electron-updater reads latest-mac.yml from the latest GitHub release, so a
// release that carries a newer app (the .zip + latest-mac.yml electron-builder
// writes next to the .dmg) is picked up automatically: downloaded in the
// background, installed when the app quits or when the person presses the
// restart button. Pre-releases are skipped, so parking extra mod jars on one
// never offers an "update". Only a signed, installed build can update itself,
// so this is a no-op when running from source.
// ---------------------------------------------------------------------------

let autoUpdater = null;
try {
  ({ autoUpdater } = require('electron-updater'));
} catch (_) { /* dev checkout without the dependency installed */ }

function setupAppUpdates(win) {
  if (!autoUpdater || !app.isPackaged) return;
  const send = (payload) => win && !win.isDestroyed() && win.webContents.send('app-update', payload);
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = false;
  autoUpdater.on('update-available', (info) => send({ state: 'downloading', version: info && info.version }));
  autoUpdater.on('download-progress', (p) => send({ state: 'downloading', frac: (p.percent || 0) / 100 }));
  autoUpdater.on('update-downloaded', (info) => send({ state: 'ready', version: info && info.version }));
  autoUpdater.on('error', (e) => send({ state: 'error', error: (e && e.message) || String(e) }));
  autoUpdater.checkForUpdates().catch(() => { /* offline, or no release yet -- not a problem */ });
}

// ---------------------------------------------------------------------------
// Window + IPC.
// ---------------------------------------------------------------------------

let mainWindow = null;

function createWindow() {
  // macOS counts the title bar in the window height; elsewhere size the page
  // itself so the layout gets the same room on every platform.
  const mac = process.platform === 'darwin';
  mainWindow = new BrowserWindow({
    width: 560,
    height: mac ? 640 : 612,
    useContentSize: !mac,
    resizable: false,
    title: 'Ares Mods',
    backgroundColor: '#14151a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  // Windows draws the File/Edit/View menu inside the window; this app has no use for it.
  if (!mac) mainWindow.removeMenu();
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // Start the self-update check only once the page can show its progress.
  mainWindow.webContents.once('did-finish-load', () => setupAppUpdates(mainWindow));
}

ipcMain.handle('get-config', () => {
  const cfg = loadConfig();
  return {
    config: cfg,
    resolvedModsDir: resolveModsDir(cfg),
    defaultModsDir: defaultModsDir(),
    platform: process.platform,
    installed: installedNames(loadInstalled())
  };
});

ipcMain.handle('save-config', (_evt, incoming) => {
  const cfg = Object.assign(loadConfig(), incoming || {});
  saveConfig(cfg);
  return { config: cfg, resolvedModsDir: resolveModsDir(cfg) };
});

ipcMain.handle('sync', async () => {
  try {
    const summary = await syncMods(mainWindow);
    return { ok: true, summary };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
});

ipcMain.handle('open-mods-folder', () => {
  const dir = resolveModsDir(loadConfig());
  fs.mkdirSync(dir, { recursive: true });
  shell.openPath(dir);
  return dir;
});

ipcMain.handle('list-optional', async () => {
  try {
    const cfg = loadConfig();
    lastOptionalFolders = await optionalFolders(cfg);
    const versions = await optional.listOptional(cfg, lastOptionalFolders, loadOptionalLedger());
    return { ok: true, versions };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
});

ipcMain.handle('install-optional', async (_evt, req) => {
  try {
    const cfg = loadConfig();
    const folder = await optionalFolderFor(cfg, String((req && req.minecraft) || ''));
    const ledger = loadOptionalLedger();
    const result = await optional.installOptional(cfg, folder, String((req && req.name) || ''), ledger);
    saveOptionalLedger(ledger);
    return { ok: true, action: result.action };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
});

ipcMain.handle('remove-optional', async (_evt, req) => {
  try {
    const cfg = loadConfig();
    const folder = await optionalFolderFor(cfg, String((req && req.minecraft) || ''));
    const ledger = loadOptionalLedger();
    const result = optional.removeOptional(folder, String((req && req.name) || ''), ledger);
    saveOptionalLedger(ledger);
    return { ok: true, action: result.action };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
});

// The repo page for optional-mods/, where people share new ones. The URL is
// built here from the config so the window can't open arbitrary links.
ipcMain.handle('open-optional-page', () => {
  const cfg = loadConfig();
  shell.openExternal(`https://github.com/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/tree/HEAD/${optional.OPTIONAL_DIR}`);
});

ipcMain.handle('install-app-update', () => {
  if (autoUpdater) autoUpdater.quitAndInstall();
  return { ok: !!autoUpdater };
});

// Windows has two launcher installs (Microsoft Store and standalone) in
// different places, but both are in the Start menu as "Minecraft Launcher", so
// start whichever one the Start menu knows about.
const WINDOWS_LAUNCH_SCRIPT =
  "$app = Get-StartApps | Where-Object { $_.Name -like 'Minecraft Launcher*' } | Select-Object -First 1; " +
  "if (-not $app) { exit 1 }; Start-Process ('shell:AppsFolder\\' + $app.AppID)";

ipcMain.handle('launch-minecraft', () => {
  return new Promise((resolve) => {
    // Opens the official Minecraft launcher app if it's installed.
    const done = (err) =>
      resolve(err ? { ok: false, error: 'Could not find the Minecraft launcher app.' } : { ok: true });
    if (process.platform === 'win32') {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_LAUNCH_SCRIPT],
        { windowsHide: true }, done);
    } else if (process.platform === 'darwin') {
      execFile('open', ['-a', 'Minecraft'], done);
    } else {
      done(new Error('unsupported platform'));
    }
  });
});

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
