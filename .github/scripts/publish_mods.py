#!/usr/bin/env python3
"""Check mods/ares-mods.json, and with --publish make the releases match it.

The Ares Mods app reads ares-mods.json from the latest release. Each Minecraft
version in it takes its jars from that release, or from the release named by
"release". A listed jar must be in this repo at mods/<minecraft>/<name>.jar, or
already be attached to that release.
"""
import hashlib, json, os, re, subprocess, sys, tempfile, zipfile

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
MODS = os.path.join(ROOT, 'mods')
NAME = 'ares-mods.json'
REPO = os.environ.get('GH_REPO', 'tyler-r-smith/ares-mods')


def gh(*args):
    return subprocess.run(['gh', *args], check=True, stdout=subprocess.PIPE, text=True).stdout


def release(ref):
    return json.loads(gh('api', f'repos/{REPO}/releases/{ref}'))


def download(tag, name, folder):
    path = os.path.join(folder, name)
    gh('release', 'download', tag, '-R', REPO, '--pattern', name, '--output', path, '--clobber')
    return path


def mod_id(path):
    with zipfile.ZipFile(path) as z:
        return json.loads(z.read('fabric.mod.json').decode('utf-8'), strict=False)['id']


def sha256(path):
    with open(path, 'rb') as f:
        return 'sha256:' + hashlib.sha256(f.read()).hexdigest()


def jars_by_tag(manifest, latest):
    out = {}
    for v in manifest['versions']:
        out.setdefault(v.get('release') or latest, set()).update(v.get('jars', []))
    return out


def check_shape(m):
    errors, folders, versions = [], set(), set()
    if not isinstance(m, dict) or not isinstance(m.get('versions'), list) or not m['versions']:
        return ['"versions" must be a list with at least one entry']
    for v in m['versions']:
        if not isinstance(v, dict):
            errors.append('every entry in "versions" must be an object')
            continue
        mc, folder, jars = v.get('minecraft'), v.get('modsDir', 'mods'), v.get('jars')
        if not isinstance(mc, str) or not re.fullmatch(r'\d+(\.\d+)+', mc):
            errors.append(f'bad "minecraft" version: {mc!r}')
        elif mc in versions:
            errors.append(f'Minecraft {mc} is listed twice')
        if not isinstance(folder, str) or not re.fullmatch(r'[A-Za-z0-9._-]+', folder) or folder in ('.', '..'):
            errors.append(f'{mc}: bad "modsDir": {folder!r}')
        elif folder in folders:
            errors.append(f'{mc}: folder {folder} is already used by another version')
        if 'release' in v and (not isinstance(v['release'], str) or not re.fullmatch(r'[A-Za-z0-9._-]+', v['release'])):
            errors.append(f'{mc}: bad "release": {v["release"]!r}')
        if not isinstance(jars, list) or not jars:
            errors.append(f'{mc}: "jars" must list at least one file')
        else:
            for j in jars:
                # GitHub renames attachments with other characters in them.
                if not isinstance(j, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._+-]*\.jar', j):
                    errors.append(f'{mc}: bad jar name {j!r} (letters, digits, . _ + - only)')
                elif jars.count(j) > 1:
                    errors.append(f'{mc}: {j} is listed twice')
        versions.add(str(mc)); folders.add(str(folder))
    return errors


def fail(errors):
    for e in dict.fromkeys(errors):
        print(f'::error::{e}')
    sys.exit(1)


def main():
    publish = '--publish' in sys.argv[1:]
    path = os.path.join(MODS, NAME)
    try:
        with open(path, encoding='utf-8') as f:
            manifest = json.load(f)
    except ValueError as e:
        fail([f'mods/{NAME} is not valid JSON: {e}'])
    errors = check_shape(manifest)
    if errors:
        fail(errors)

    latest = release('latest')
    releases = {latest['tag_name']: latest}
    uploads = {}
    with tempfile.TemporaryDirectory() as tmp:
        for v in manifest['versions']:
            mc, tag = v['minecraft'], v.get('release') or latest['tag_name']
            if tag not in releases:
                try:
                    releases[tag] = release(f'tags/{tag}')
                except subprocess.CalledProcessError:
                    errors.append(f'{mc}: could not read the release {tag}; does it exist?')
                    continue
            attached = {a['name']: a for a in releases[tag]['assets']}
            ids = {}
            for name in v['jars']:
                local = os.path.join(MODS, mc, name)
                if os.path.isfile(local):
                    # Players re-download a file whenever it is re-uploaded, so skip identical ones.
                    if name not in attached or attached[name].get('digest') != sha256(local):
                        if uploads.get((tag, name), local) != local and sha256(uploads[(tag, name)]) != sha256(local):
                            errors.append(f'{name}: two different files would go on release {tag}')
                        uploads[(tag, name)] = local
                    jar = local
                elif name in attached:
                    jar = download(tag, name, tmp)
                else:
                    errors.append(f'{mc}: {name} is not at mods/{mc}/{name} and not on release {tag}')
                    continue
                try:
                    ident = mod_id(jar)
                except Exception as e:
                    errors.append(f'{mc}: {name} is not a readable Fabric mod ({e})')
                    continue
                if ident in ids:
                    errors.append(f'{mc}: {ids[ident]} and {name} are the same mod ({ident}); Minecraft would not start')
                ids[ident] = name
            folder = os.path.join(MODS, mc)
            for f in sorted(os.listdir(folder)) if os.path.isdir(folder) else []:
                if f.endswith('.jar') and f not in v['jars']:
                    errors.append(f'mods/{mc}/{f} is not listed under {mc} in {NAME}')
        if errors:
            fail(errors)

        live = None
        if any(a['name'] == NAME for a in latest['assets']):
            with open(download(latest['tag_name'], NAME, tmp), encoding='utf-8') as f:
                live = json.load(f)

    # Only take away jars the old list had and the new one drops. Anything else
    # on a release was put there by hand and is left alone.
    removals = []
    if live:
        new = jars_by_tag(manifest, latest['tag_name'])
        for tag, names in jars_by_tag(live, latest['tag_name']).items():
            gone = names - new.get(tag, set())
            if gone:
                rel = releases.get(tag) or release(f'tags/{tag}')
                removals += [(tag, a['name']) for a in rel['assets'] if a['name'] in gone]

    for tag, name in uploads:
        print(f'upload  {name} -> {tag}')
    if live != manifest:
        print(f'upload  {NAME} -> {latest["tag_name"]}')
    for tag, name in sorted(removals):
        print(f'remove  {name} from {tag}')
    if not uploads and live == manifest and not removals:
        print('Releases already match; nothing to do.')
    if not publish:
        print('Check passed. Merging to main makes the changes above.')
        return

    # New jars, then the list, then old jars: the list never names a missing jar.
    for (tag, name), local in uploads.items():
        gh('release', 'upload', tag, local, '-R', REPO, '--clobber')
    if live != manifest:
        gh('release', 'upload', latest['tag_name'], path, '-R', REPO, '--clobber')
    for tag, name in removals:
        gh('release', 'delete-asset', tag, name, '-R', REPO, '--yes')
    print('Published.')


if __name__ == '__main__':
    main()
