#!/usr/bin/env python3
"""Refresh the .dmg entry in dist/latest-mac.yml after the DMG was re-signed.

electron-builder writes latest-mac.yml before sign-and-notarize.sh codesigns and
staples the DMG, which changes its bytes. electron-updater installs from the
.zip, so the stale DMG hash never breaks updates -- but keep the file honest."""
import base64, hashlib, os, re, sys
d = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'dist')
yml = os.path.join(d, 'latest-mac.yml')
text = open(yml).read()
for name in re.findall(r'url: (\S+\.dmg)', text):
    data = open(os.path.join(d, name), 'rb').read()
    sha = base64.b64encode(hashlib.sha512(data).digest()).decode()
    text = re.sub(r'(url: ' + re.escape(name) + r'\n\s+sha512: )\S+(\n\s+size: )\d+',
                  lambda m: m.group(1) + sha + m.group(2) + str(len(data)), text)
    print('latest-mac.yml:', name, 'sha512/size refreshed')
open(yml, 'w').write(text)
