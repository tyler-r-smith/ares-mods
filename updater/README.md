# Ares Mods — updater app

A small macOS and Windows app for non-technical family members. On launch it checks a
GitHub repo's **latest release**, downloads every `.jar` attached to it, and
drops them into the Minecraft `mods` folder — installing new mods and replacing
old versions automatically. That's it: no game-launching or account handling,
so there's nothing fragile to break.

```
GitHub release (you publish)  ──►  Ares Mods app  ──►  ~/Library/Application Support/minecraft/mods
   randomclock-1.0.1.jar                                   (old versions removed, new ones added)
   fabric-api-0.155.2+26.2.jar
```

On Windows the mods folder is `%APPDATA%\.minecraft\mods`.

## Windows (app 1.3.0+)

`npm run dist:win` cross-builds `dist/AresMods-Setup-<v>.exe` on the Mac (no
Windows PC or Wine install needed; `sign-and-notarize.sh` runs it after the Mac
build). Attach the `.exe` **and `latest.yml`** to the main release: the `.exe` is
the first install, and installed copies update themselves from that pair, the
same way Macs use the `.zip` + `latest-mac.yml`.

- **It is not code-signed.** The first run shows a blue "Windows protected your
  PC" box: click **More info → Run anyway**. It installs per user (no admin
  prompt) and adds Start menu + desktop shortcuts. Self-updates do not show
  the box again.
- Windows has two official launchers. The Microsoft Store one keeps its
  profiles in `launcher_profiles_microsoft_store.json`, the standalone one in
  `launcher_profiles.json`; the app writes the Fabric profile into whichever
  exist.
- Windows will not replace a mod jar while the game is running. The app leaves
  that mods folder untouched, says "Close Minecraft first", and finishes on the
  next Update.

## One-time setup (you, Tyler)

1. **Make a GitHub repo** to hold the jars, e.g. `tylersmith/minecraft-mods`
   (public is simplest; private works too with a token — see below).

2. **Publish a Release** and attach the jars family members need:
   - `randomclock-1.0.0.jar` (built from `../randomclock`)
   - `fabric-api-0.155.2+26.2.jar` (so their Fabric API always matches the servers)

   Attach **both** to every release — the app installs whatever `.jar` files are
   on the *latest* release and removes any it previously installed that are no
   longer there. To ship an update later, just cut a new release with the new
   jars; nothing else to touch.

3. **Point the app at your repo.** Either edit `config.default.json`
   (`owner` / `repo`) before building, or leave it and have each person type it
   into the app's Settings once.

4. **Build the app:**
   ```bash
   cd updater
   npm install
   npm run dist        # produces dist/Ares Mods-1.0.0.dmg  (and a .zip)
   ```

5. **Hand out the `.dmg`** (only needed once per machine from 1.2.0 on — see below). Because it's unsigned, macOS Gatekeeper will
   complain the first time. Two options:
   - Tell them to **right-click the app → Open** (then "Open" in the dialog) —
     only needed once.
   - Or clear the quarantine flag before sending, or have them run:
     ```bash
     xattr -dr com.apple.quarantine "/Applications/Ares Mods.app"
     ```
   - Optional: give it an **ad-hoc signature** so it's less scary
     (`codesign --deep --force -s - "dist/mac/Ares Mods.app"` before zipping).
     A real Developer ID signature removes the warning entirely but needs a
     paid Apple Developer account.

## One-time setup (family members)

They still need the base game and Fabric Loader — the app only manages mods:

1. Install **Minecraft: Java Edition** (official launcher) and log in.
2. Install **Fabric Loader for 26.2** using the official installer from
   <https://fabricmc.net/use/installer/> → run it → it adds a "fabric-loader"
   profile to the Minecraft launcher.
3. Open **Ares Mods** and press **Update Mods**. Done — `randomclock` and Fabric
   API are now in place.
4. In the Minecraft launcher, pick the **fabric-loader** profile and Play.

After that, they just open **Ares Mods** now and then (it auto-checks on launch)
and press Update if anything's new.

## Several Minecraft versions at once (app 1.2.0+)

Fabric loads every jar in one folder, so a 26.2 and a 26.3 client cannot share
`mods`. When the servers are mid-upgrade, attach an **`ares-mods.json`** to the
release and the app sets up one launcher profile and one mods folder per
version:

```json
{ "versions": [
    { "minecraft": "26.2", "modsDir": "mods",      "jars": ["fabric-api-0.155.2+26.2.jar", "randomclock-1.11.0.jar"] },
    { "minecraft": "26.3", "modsDir": "mods-26.3", "release": "mods-26.3",
      "jars": ["fabric-api-0.161.0+26.3.jar", "randomclock-1.11.1.jar"] } ] }
```

- Each `jars` entry names an asset attached to the same release.
- `modsDir` is relative to the Minecraft folder; the extra profile gets
  `-Dfabric.modsFolder=<modsDir>` so Fabric reads only that folder.
- Modrinth mods (`modrinthMods` in config) are resolved per version automatically.
- The family then picks `fabric-loader-26.2` or `fabric-loader-26.3` in the
  launcher to match the server. A release **without** a manifest behaves as
  before: one version (`mcVersion` from config), everything into `mods`.
- To retire a version later, drop it from the manifest; its jars are removed
  from that folder on the next Update (hand-added files are left alone).
- **Keep the extra version's jars on a pre-release** and point at it with
  `"release": "<tag>"` (as in the example above). Apps older than 1.2.0 ignore
  the manifest and copy every jar on the *latest* release into `mods`; GitHub
  never reports a pre-release as latest, so an old app only ever sees the jars
  it can use. Publish the pre-release first, then the main release.

## The app updates itself (1.2.0+)

`npm run dist` writes three files: `AresMods-<v>-universal.dmg` (for first
installs), `AresMods-<v>-universal-mac.zip` and `latest-mac.yml`. Attach **all
three** to the main release. Every installed copy checks `latest-mac.yml` on
launch, downloads the zip in the background, and installs it on quit (or when
the person presses *Restart to update*). Bump `version` in package.json for
every build you attach, or installed apps will not see it as newer. The
check skips pre-releases, so a `mods-26.3`-style pre-release never triggers it.

## Optional Mods tab (1.4.0+)

The app has two tabs: **My Mods** (the required mods, same as before) and
**Optional Mods**. The Optional Mods tab lists the jars in
`optional-mods/<mc version>/` in this repo, along with the description and
"needs" columns from that folder's `README.md` table. People can pick what
they want with **Install**, **Update** or **Remove**.

- Nothing is installed automatically, and *Update Mods* never touches optional jars.
- Downloads are checked against GitHub's file hash before they are saved.
- **Remove** only deletes jars the app installed from this tab. It tracks
  them in a separate `optional.json` file.
- A new version with a new file name (`zoom-1.0.jar` → `zoom-1.1.jar`) shows
  as **Update** and replaces the old jar. If Minecraft is open, nothing is changed.
- A mod that's been removed from the repo stays listed with a **Remove** button
  until the person removes it.
- If a different version of the same mod is already in the mods folder, the
  install is blocked, because two copies of one mod stop Minecraft from starting.
- When several Minecraft versions are set up, a version picker appears.

To share a mod, upload the jar to `optional-mods/<version>/` and add a row to
that folder's README table.

## Private repo (optional)

If the mods repo is private, create a GitHub **fine-grained personal access
token** with read-only *Contents* access to that repo, and paste it into the
app's Settings → *Access token*. Public repos need no token.

## What the app will and won't touch

- It only removes jars **it installed itself** (tracked in its own
  `installed.json`). Any other mods a person added by hand are left alone.
- Optional mods are only added or removed when someone clicks a button in the
  Optional Mods tab.
- It never modifies the game, launcher profiles, or accounts.
