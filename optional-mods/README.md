# Optional mods (shared, not required)

A place to share mods that are **nice to have but not needed** to play on ares.
Anyone can browse and download them; nothing here is installed automatically.

> The **Ares Mods** app only installs the jars listed in `ares-mods.json` from the
> repo's Releases. It never looks in this folder, so adding a mod here will **not**
> push it to anyone's game.

## Folders
| Folder | For |
|---|---|
| [`26.2/`](26.2/) | Minecraft **26.2** (the `mods` folder) |
| [`26.3/`](26.3/) | Minecraft **26.3** (the `mods-26.3` folder) |

Use the folder that matches the Minecraft version you play. A mod built for the
wrong version will stop Minecraft from starting.

## Downloading a mod
1. Open the folder for your version and click the `.jar` you want.
2. Click the **Download raw file** button (the download arrow, top right of the file view).
3. Put the jar in your Minecraft mods folder for that version:
   - Mac: `~/Library/Application Support/minecraft/mods` (26.2) or `.../minecraft/mods-26.3` (26.3)
   - Windows: `%APPDATA%\.minecraft\mods` (26.2) or `%APPDATA%\.minecraft\mods-26.3` (26.3)
4. Restart Minecraft.

To remove a mod later, delete its jar from that folder.

## Sharing a mod
1. Open the right version folder on GitHub, then **Add file → Upload files**.
2. Drop in the `.jar`, write a short description in the commit message, and commit.
3. Add a line for it to the list in that folder's `README.md`: what it does, and
   anything else it needs (e.g. "needs Cloth Config").

Please only share mods that:
- are **client-side** (HUDs, minimaps, zoom, performance, visuals). Mods that add
  blocks, items or mobs only work if the server has them too, so they belong in the
  required mods instead;
- come from a trusted source (Modrinth, CurseForge, or the mod author's GitHub);
- are **allowed to be re-shared** by their license.

Uploading needs write access to this repo; ask Tyler to be added.
