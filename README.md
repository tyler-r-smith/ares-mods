# Ares Mods

Minecraft mod distribution for the family server (**ares**, Fabric **26.2** and **26.3**).

The **Ares Mods** desktop app reads the mods list on this repo's **latest Release**
and installs those mods into each player's Minecraft folder. The app's own source is
in [`updater/`](updater/).

## Changing the mods
[`mods/ares-mods.json`](mods/ares-mods.json) lists the mods for each Minecraft version.
To add or update one, open a pull request that:

1. adds the jar at `mods/<minecraft version>/`, for example `mods/26.3/randomclock-1.12.0.jar`;
2. puts its file name in `ares-mods.json`, **replacing** the old version's name.

To remove a mod, delete its name from the list (and its jar, if it is in `mods/`).

The pull request is checked for mistakes that would stop Minecraft from starting, such as
a missing file or two versions of one mod. Once Tyler merges it, the releases are updated
automatically, and players get the change the next time they open **Ares Mods** or press
**Update Mods**. Don't edit `ares-mods.json` on the release by hand: the next merge replaces it.

## Updating the app itself
Merging does **not** release a new version of the app. See
[`updater/README.md`](updater/README.md) for building one and attaching it to the release.

## Optional mods
Mods that are **nice to have but not required** live in [`optional-mods/`](optional-mods/),
one folder per Minecraft version. The Ares Mods app never installs anything from there;
download what you like by hand. See the [optional mods guide](optional-mods/README.md).
