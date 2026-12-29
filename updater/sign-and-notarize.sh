#!/bin/bash
# Build, sign, notarize and verify "Ares Mods" for distribution (macOS), then
# build the Windows installer next to it.
#
# One-time setup this script cannot do for you:
#   1. Create a Developer ID Application certificate:
#      Xcode -> Settings -> Accounts -> select team -> Manage Certificates...
#      -> "+" -> Developer ID Application
#   2. Create an app-specific password at appleid.apple.com
#      (Sign-In and Security -> App-Specific Passwords). Your normal Apple ID
#      password will not work.
# The script prompts for #2 on first run and stores it in your keychain, so you
# only ever type it once.

set -euo pipefail

TEAM_ID="UH8744TV4K"
KEYCHAIN_PROFILE="ares-mods"
cd "$(dirname "$0")"

echo "==> Checking for Developer ID Application certificate"
if ! security find-identity -v -p codesigning | grep -q "Developer ID Application"; then
  echo
  echo "  MISSING. No Developer ID Application certificate in your keychain."
  echo "  Create one, then re-run this script:"
  echo
  echo "    Xcode -> Settings -> Accounts -> select your team"
  echo "      -> Manage Certificates... -> \"+\" -> Developer ID Application"
  echo
  echo "  (You get 5 per team and they are awkward to revoke, so don't churn."
  echo "   Once it exists, export the private key from Keychain Access as a"
  echo "   backup -- losing it costs you another slot.)"
  exit 1
fi
IDENTITY="$(security find-identity -v -p codesigning \
  | grep "Developer ID Application" | head -1 | sed 's/.*"\(.*\)"/\1/')"
echo "  found: $IDENTITY"

echo
echo "==> Checking for stored notarization credentials"
if xcrun notarytool history --keychain-profile "$KEYCHAIN_PROFILE" >/dev/null 2>&1; then
  echo "  found: keychain profile '$KEYCHAIN_PROFILE'"
else
  echo "  Not set up yet. Storing them now -- this happens once."
  echo "  You'll be asked for your Apple ID and the APP-SPECIFIC password."
  echo
  xcrun notarytool store-credentials "$KEYCHAIN_PROFILE" --team-id "$TEAM_ID"
fi

echo
echo "==> Building (this uploads to Apple and waits for notarization; expect a few minutes)"
export APPLE_KEYCHAIN_PROFILE="$KEYCHAIN_PROFILE"
export APPLE_TEAM_ID="$TEAM_ID"
# Wipe old artifacts first. Without this, a build that fails early leaves the
# PREVIOUS run's .dmg sitting in dist/, the artifact check below passes on that
# stale file, and we sign, notarize and bless the wrong binary.
rm -rf dist

# electron-builder can crash AFTER writing valid artifacts (e.g. building
# auto-update metadata). Don't abort on that -- check for the artifacts instead.
BUILD_RC=0
npm run dist || BUILD_RC=$?

APP="$(find dist -maxdepth 2 -name "Ares Mods.app" -print -quit)"
DMG="$(find dist -maxdepth 1 -name "*.dmg" -print -quit)"

if [ -z "$APP" ] || [ -z "$DMG" ]; then
  echo "Build failed (exit $BUILD_RC) -- no .app/.dmg produced. See output above." >&2
  exit 1
fi
[ "$BUILD_RC" -ne 0 ] && echo "  NOTE: electron-builder exited $BUILD_RC but artifacts exist; continuing."

# electron-builder notarizes the .app but NOT the .dmg wrapping it, and the .dmg
# is what people actually download. Unsigned/unnotarized, Gatekeeper rejects it.
echo
echo "==> Signing and notarizing the DMG (electron-builder does not do this)"
codesign --sign "$IDENTITY" --timestamp "$DMG"
xcrun notarytool submit "$DMG" --keychain-profile "$KEYCHAIN_PROFILE" --wait
xcrun stapler staple "$DMG"
# Re-signing changed the DMG bytes; refresh its entry in latest-mac.yml.
python3 ./fix-latest-yml.py

echo
echo "==> Verifying signature"
codesign --verify --deep --strict --verbose=2 "$APP"

echo
echo "==> Verifying notarization tickets are stapled"
xcrun stapler validate "$APP"
xcrun stapler validate "$DMG"

echo
echo "==> Gatekeeper check (this is what your family's Mac will do)"
spctl --assess --type exec -vvv "$APP"
spctl --assess --type open --context context:primary-signature -vvv "$DMG"

echo
echo "==> Architectures (must list both for Intel + Apple Silicon)"
lipo -archs "$APP/Contents/MacOS/Ares Mods"

echo
echo "==> Building the Windows installer (unsigned; cross-built here, no Windows PC needed)"
npm run dist:win

echo
echo "==> Attach ALL of these to the GitHub release."
echo "    Mac apps update themselves from the .zip + latest-mac.yml,"
echo "    Windows apps from the .exe + latest.yml."
ls -1 dist/*.dmg dist/*.zip dist/latest-mac.yml dist/*.exe dist/latest.yml

echo
echo "-------------------------------------------------------------------"
echo "Look for 'source=Notarized Developer ID' just above."
echo "If it says 'Unnotarized Developer ID', the ticket did not staple and"
echo "your family will still get the scary warning -- do not ship it."
echo
echo "App: $APP"
[ -n "$DMG" ] && echo "DMG: $DMG"
echo "-------------------------------------------------------------------"
