'use strict';

const $ = (id) => document.getElementById(id);

const el = {
  appUpdate: $('appUpdate'),
  appUpdateTitle: $('appUpdateTitle'),
  appUpdateDetail: $('appUpdateDetail'),
  appRestartBtn: $('appRestartBtn'),
  home: $('home'),
  settings: $('settings'),
  statusDot: $('statusDot'),
  statusTitle: $('statusTitle'),
  statusDetail: $('statusDetail'),
  progressWrap: $('progressWrap'),
  progressBar: $('progressBar'),
  updateBtn: $('updateBtn'),
  launchBtn: $('launchBtn'),
  folderBtn: $('folderBtn'),
  modList: $('modList'),
  settingsBtn: $('settingsBtn'),
  saveBtn: $('saveBtn'),
  backBtn: $('backBtn'),
  owner: $('owner'),
  repo: $('repo'),
  token: $('token'),
  modsDir: $('modsDir'),
  autoSync: $('autoSync')
};

function setStatus(state, title, detail) {
  el.statusDot.className = 'dot ' + state;
  el.statusTitle.textContent = title;
  if (detail !== undefined) el.statusDetail.textContent = detail;
}

function renderModList(results, installed) {
  el.modList.innerHTML = '';
  const rows = results && results.length
    ? results
    : (installed || []).map((i) => ({ name: i.name, action: 'up-to-date', folder: i.folder }));
  if (!rows.length) {
    el.modList.innerHTML = '<li class="muted">Nothing synced yet.</li>';
    return;
  }
  for (const r of rows) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = r.name;
    // Which Minecraft version this row belongs to, once a release ships more
    // than one. Older single-version releases carry neither field.
    const where = r.version || (r.folder && r.folder !== 'mods' ? r.folder : null);
    if (where) {
      const ver = document.createElement('span');
      ver.className = 'ver';
      ver.textContent = where;
      name.appendChild(ver);
    }
    const tag = document.createElement('span');
    const cls = r.action.replace(/-/g, '');
    tag.className = 'tag ' + cls;
    tag.textContent = r.action;
    li.appendChild(name);
    li.appendChild(tag);
    el.modList.appendChild(li);
  }
}

// 'darwin', 'win32', ... -- only used to word instructions for the right computer.
let platform = 'darwin';

async function refreshFromConfig() {
  const { config, installed, platform: plat, defaultModsDir } = await window.api.getConfig();
  if (plat) platform = plat;
  if (defaultModsDir) el.modsDir.placeholder = defaultModsDir;
  el.owner.value = config.owner && !config.owner.startsWith('CHANGE_ME') ? config.owner : '';
  el.repo.value = config.repo && !config.repo.startsWith('CHANGE_ME') ? config.repo : '';
  el.token.value = config.token || '';
  el.modsDir.value = config.modsDir || '';
  el.autoSync.checked = config.autoSyncOnLaunch !== false;
  renderModList(null, installed || []);
  return config;
}

async function doSync() {
  el.updateBtn.disabled = true;
  el.progressWrap.classList.remove('hidden');
  el.progressBar.style.width = '0%';
  setStatus('working', 'Checking…', 'Looking for the latest release.');

  const res = await window.api.sync();

  el.progressWrap.classList.add('hidden');
  el.updateBtn.disabled = false;

  if (!res.ok) {
    setStatus('err', "Couldn't update", res.error);
    return;
  }

  const s = res.summary;
  const changed = s.results.filter((r) => r.action !== 'up-to-date');
  const setAside = s.results.filter((r) => r.action === 'set-aside');
  let detail = changed.length
    ? changed.length + ' change' + (changed.length > 1 ? 's' : '') + ' from ' + (s.tag || 'latest')
    : 'Everything is already up to date (' + (s.tag || 'latest') + ').';
  if (s.versions && s.versions.length > 1) {
    detail += ' Pick the launcher profile that matches the server: ' +
      s.versions.map((v) => 'fabric-loader-' + v.minecraft).join(' or ') + '.';
  }
  if (setAside.length) {
    detail += ' — moved ' + setAside.length + ' older ' +
      (setAside.length > 1 ? 'copies' : 'copy') +
      ' you already had into a "mods-backup" folder so Minecraft can start.';
  }

  // Fabric problems don't stop the mods downloading, but the game won't load
  // them without it — so say so loudly rather than showing a green tick.
  const FABRIC_TROUBLE = {
    'launcher-open': (platform === 'darwin'
      ? 'Quit the Minecraft launcher (Cmd+Q)'
      : 'Close the Minecraft launcher') +
      ' and press Update again — Fabric profiles can\'t be set up while it\'s open.',
    'needs-minecraft': 'Install Minecraft and run it once first, then press Update again to set up Fabric.',
    'profiles-unreadable': 'Your Minecraft launcher settings file couldn\'t be read, so Fabric was left alone. Ask Tyler.',
    failed: 'Fabric Loader could not be set up. The mods downloaded, but Minecraft won\'t load them yet.'
  };
  const trouble = s.fabric && FABRIC_TROUBLE[s.fabric.action];
  // Windows won't replace a mod file the running game has open. Those mods
  // were left as they were, so this comes before everything else.
  const inUse = s.results.some((r) => r.action === 'in-use');
  if (inUse) {
    setStatus('warn', 'Close Minecraft first',
      'Minecraft is running, so some mods couldn\'t be replaced. Close the game and press Update again.');
  } else if (trouble) {
    setStatus('warn', 'Mods updated — one thing left', trouble);
  } else {
    setStatus('ok', 'Up to date!', detail);
  }
  renderModList(s.results, s.installed);
}

// --- the app updating itself ---------------------------------------------

window.api.onAppUpdate((p) => {
  if (p.state === 'error') { el.appUpdate.classList.add('hidden'); return; }
  el.appUpdate.classList.remove('hidden');
  if (p.state === 'downloading') {
    el.appUpdateTitle.textContent = 'Downloading Ares Mods ' + (p.version ? p.version + '…' : 'update…');
    el.appUpdateDetail.textContent = p.frac != null
      ? Math.round(p.frac * 100) + '% — you can keep using it meanwhile.'
      : 'You can keep using it meanwhile.';
    el.appRestartBtn.classList.add('hidden');
  } else if (p.state === 'ready') {
    el.appUpdateTitle.textContent = 'Ares Mods ' + (p.version || '') + ' is ready';
    el.appUpdateDetail.textContent = 'It installs itself when you quit, or restart now.';
    el.appRestartBtn.classList.remove('hidden');
  }
});

el.appRestartBtn.addEventListener('click', () => window.api.installAppUpdate());

// --- events ---------------------------------------------------------------

el.updateBtn.addEventListener('click', doSync);

el.launchBtn.addEventListener('click', async () => {
  const r = await window.api.launchMinecraft();
  if (!r.ok) setStatus('err', 'Launch failed', r.error);
});

el.folderBtn.addEventListener('click', () => window.api.openModsFolder());

el.settingsBtn.addEventListener('click', () => {
  el.home.classList.add('hidden');
  el.settings.classList.remove('hidden');
});

el.backBtn.addEventListener('click', () => {
  el.settings.classList.add('hidden');
  el.home.classList.remove('hidden');
});

el.saveBtn.addEventListener('click', async () => {
  await window.api.saveConfig({
    owner: el.owner.value.trim(),
    repo: el.repo.value.trim(),
    token: el.token.value.trim(),
    modsDir: el.modsDir.value.trim(),
    autoSyncOnLaunch: el.autoSync.checked
  });
  el.settings.classList.add('hidden');
  el.home.classList.remove('hidden');
  setStatus('idle', 'Saved', 'Settings updated. Press Update to sync.');
});

window.api.onStatus((p) => {
  if (p.state === 'checking') setStatus('working', 'Checking…', p.message);
  else if (p.state === 'downloading') setStatus('working', 'Downloading…', p.message);
});

window.api.onProgress((p) => {
  el.progressWrap.classList.remove('hidden');
  el.progressBar.style.width = Math.round(p.frac * 100) + '%';
});

// --- boot -----------------------------------------------------------------

(async () => {
  const cfg = await refreshFromConfig();
  const configured = cfg.owner && !cfg.owner.startsWith('CHANGE_ME') && cfg.repo && !cfg.repo.startsWith('CHANGE_ME');
  if (!configured) {
    setStatus('idle', 'Welcome!', 'Open Settings (⚙) and enter the GitHub repo to sync from.');
  } else if (cfg.autoSyncOnLaunch !== false) {
    doSync();
  } else {
    setStatus('idle', 'Ready', 'Press Update to sync your mods.');
  }
})();
