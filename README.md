# Ares Mods

Minecraft mod distribution for the family server (**ares**, Fabric **26.2**).

The **Ares Mods** desktop app reads this repo's **latest Release** and installs
every `.jar` attached to it into each player's Minecraft `mods` folder — so
publishing a new release here updates everyone automatically.

## What's in the current release
- **`randomclock-1.0.0.jar`** — Random Redstone Clock: a block that emits a
  redstone pulse at seeded-random intervals (blocks sharing a seed pulse in sync).
  Right-click to configure.
- **`fabric-api-0.155.2+26.2.jar`** — required Fabric API for MC 26.2.
- **`Ares Mods-*.dmg`** — the macOS updater app itself (universal: Intel + Apple Silicon).

## Publishing an update
Cut a new Release and attach the updated jars (keep Fabric API attached so it
stays matched to the servers). Players open **Ares Mods** and press **Update Mods**.

## Optional mods
Mods that are **nice to have but not required** live in [`optional-mods/`](optional-mods/),
one folder per Minecraft version. The Ares Mods app never installs anything from there;
download what you like by hand. See the [optional mods guide](optional-mods/README.md).
