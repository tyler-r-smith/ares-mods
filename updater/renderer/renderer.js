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
  autoSync: $('autoSync'),
  tabs: $('tabs'),
  tabMine: $('tabMine'),
  tabOptional: $('tabOptional'),
  optional: $('optional'),
  optDot: $('optDot'),
  optTitle: $('optTitle'),
  optDetail: $('optDetail'),
  optRefreshBtn: $('optRefreshBtn'),
  optVersions: $('optVersions'),
  optList: $('optList'),
  optShareBtn: $('optShareBtn')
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

// --- optional mods tab -----------------------------------------------------
//
// Mods from the repo's optional-mods/<version>/ folders. Nothing here is
// installed unless the person clicks Install, and Update Mods never touches
// them.

let optVersions = [];      // [{ minecraft, modsDir, mods: [...] }]
let optSelected = null;    // Minecraft version shown
let optLoaded = false;
let optBusy = false;

const OPT_BUTTON = {
  available: { label: 'Install', cls: 'primary' },
  update: { label: 'Update', cls: 'primary' },
  installed: { label: 'Remove', cls: '' },
  present: { label: 'Already added', cls: '', disabled: true },
  conflict: { label: 'Have another version', cls: '', disabled: true },
  orphan: { label: 'Remove', cls: '' }
};

function setOptStatus(state, title, detail) {
  el.optDot.className = 'dot ' + state;
  el.optTitle.textContent = title;
  if (detail !== undefined) el.optDetail.textContent = detail;
}

function showTab(which) {
  const optionalTab = which === 'optional';
  el.home.classList.toggle('hidden', optionalTab);
  el.optional.classList.toggle('hidden', !optionalTab);
  el.tabMine.classList.toggle('active', !optionalTab);
  el.tabOptional.classList.toggle('active', optionalTab);
  if (optionalTab && !optLoaded) loadOptional();
}

function sizeLabel(bytes) {
  if (!bytes) return '';
  return bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB';
}

function renderOptVersions() {
  el.optVersions.innerHTML = '';
  // Only worth a picker when the servers run more than one Minecraft version.
  el.optVersions.classList.toggle('hidden', optVersions.length < 2);
  for (const v of optVersions) {
    const b = document.createElement('button');
    b.textContent = 'Minecraft ' + v.minecraft;
    if (v.minecraft === optSelected) b.className = 'active';
    b.addEventListener('click', () => { optSelected = v.minecraft; renderOptVersions(); renderOptList(); });
    el.optVersions.appendChild(b);
  }
}

function renderOptList() {
  el.optList.innerHTML = '';
  const v = optVersions.find((x) => x.minecraft === optSelected);
  if (!v || !v.mods.length) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = 'No optional mods for Minecraft ' + (optSelected || '') + ' yet.';
    el.optList.appendChild(li);
    return;
  }
  for (const mod of v.mods) {
    const li = document.createElement('li');
    const info = document.createElement('div');
    info.className = 'opt-info';
    const name = document.createElement('div');
    name.className = 'opt-name';
    name.textContent = mod.name;
    const size = document.createElement('span');
    size.className = 'ver';
    size.textContent = sizeLabel(mod.size);
    name.appendChild(size);
    info.appendChild(name);
    if (mod.description) {
      const d = document.createElement('div');
      d.className = 'muted';
      d.textContent = mod.description;
      info.appendChild(d);
    }
    if (mod.needs) {
      const n = document.createElement('div');
      n.className = 'muted needs';
      n.textContent = 'Also needs: ' + mod.needs;
      info.appendChild(n);
    }
    if (mod.status === 'conflict') {
      const c = document.createElement('div');
      c.className = 'needs warn-text';
      c.textContent = 'You already have ' + mod.conflictWith + '. Two versions of one mod stop Minecraft from starting.';
      info.appendChild(c);
    }
    if (mod.status === 'orphan') {
      const o = document.createElement('div');
      o.className = 'muted needs';
      o.textContent = 'No longer shared. You can remove it.';
      info.appendChild(o);
    }
    if (mod.status === 'update' && mod.replaces && mod.replaces.length) {
      const r = document.createElement('div');
      r.className = 'muted needs';
      r.textContent = 'New version of ' + mod.replaces.join(', ') + '. Updating replaces it.';
      info.appendChild(r);
    }

    const spec = OPT_BUTTON[mod.status] || OPT_BUTTON.available;
    const btn = document.createElement('button');
    btn.textContent = spec.label;
    btn.className = spec.cls;
    btn.disabled = !!spec.disabled || optBusy;
    if (!spec.disabled) btn.addEventListener('click', () => optAction(v.minecraft, mod));

    li.appendChild(info);
    li.appendChild(btn);
    el.optList.appendChild(li);
  }
}

// Returns true if the list loaded.
async function loadOptional() {
  setOptStatus('working', 'Checking…', 'Looking for optional mods.');
  const res = await window.api.listOptional();
  if (!res.ok) {
    setOptStatus('err', "Couldn't load optional mods", res.error);
    return false;
  }
  optLoaded = true;
  optVersions = res.versions || [];
  if (!optVersions.some((v) => v.minecraft === optSelected)) {
    optSelected = optVersions.length ? optVersions[optVersions.length - 1].minecraft : null;
  }
  const count = optVersions.reduce((n, v) => n + v.mods.length, 0);
  setOptStatus('idle', 'Extras you can add',
    count ? 'Not needed to play. Add what you like, then restart Minecraft.'
          : 'Nobody has shared an optional mod yet.');
  renderOptVersions();
  renderOptList();
  return true;
}

async function optAction(minecraft, mod) {
  if (optBusy) return;
  optBusy = true;
  renderOptList();
  const removing = mod.status === 'installed' || mod.status === 'orphan';
  setOptStatus('working', (removing ? 'Removing ' : 'Downloading ') + mod.name + '…');
  const res = removing
    ? await window.api.removeOptional(minecraft, mod.name)
    : await window.api.installOptional(minecraft, mod.name);
  optBusy = false;
  if (!res.ok) {
    setOptStatus('err', "Couldn't " + (removing ? 'remove ' : 'add ') + mod.name, res.error);
    renderOptList();
    return;
  }
  const done = removing ? 'Removed ' + mod.name
    : (mod.status === 'update' ? 'Updated to ' : 'Added ') + mod.name;
  const restart = 'Restart Minecraft (pick the fabric-loader-' + minecraft + ' profile) to ' + (removing ? 'unload' : 'use') + ' it.';
  if (await loadOptional()) {
    setOptStatus('ok', done, restart);
  } else {
    // The action worked; only the refresh failed. Say both.
    setOptStatus('err', done + ", but the list didn't refresh", restart + ' Press ⟳ to try again.');
  }
}

el.tabMine.addEventListener('click', () => showTab('mine'));
el.tabOptional.addEventListener('click', () => showTab('optional'));
el.optRefreshBtn.addEventListener('click', () => { if (!optBusy) loadOptional(); });
el.optShareBtn.addEventListener('click', () => window.api.openOptionalPage());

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
  el.optional.classList.add('hidden');
  el.tabs.classList.add('hidden');
  el.settings.classList.remove('hidden');
});

el.backBtn.addEventListener('click', () => {
  el.settings.classList.add('hidden');
  el.tabs.classList.remove('hidden');
  showTab('mine');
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
  el.tabs.classList.remove('hidden');
  showTab('mine');
  optLoaded = false; // the repo may have changed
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
