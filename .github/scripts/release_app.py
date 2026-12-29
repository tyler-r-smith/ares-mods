#!/usr/bin/env python3
"""Release the Ares Mods app: decide whether to, and attach a finished build.

  release_app.py needed   prints needed=true when updater/package.json has a newer
                          version than the app on the latest release
  release_app.py upload   attaches updater/dist to the latest release
"""
import glob, json, os, re, subprocess, sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
DIST = os.path.join(ROOT, 'updater', 'dist')
REPO = os.environ.get('GH_REPO', 'tyler-r-smith/ares-mods')
FEEDS = ['latest-mac.yml', 'latest.yml']  # what installed Mac / Windows apps check


def gh(*args):
    return subprocess.run(['gh', *args], check=True, stdout=subprocess.PIPE, text=True).stdout


def feed_version(text):
    return re.search(r'^version: *[\'"]?([0-9.]+)', text, re.M).group(1)


def number(version):
    if not re.fullmatch(r'\d+\.\d+\.\d+', version):
        sys.exit(f'::error::version must look like 1.4.0, not {version!r}')
    return tuple(int(p) for p in version.split('.'))


def main():
    with open(os.path.join(ROOT, 'updater', 'package.json'), encoding='utf-8') as f:
        version = json.load(f)['version']
    latest = json.loads(gh('api', f'repos/{REPO}/releases/latest'))
    tag, attached = latest['tag_name'], [a['name'] for a in latest['assets']]
    live = {f: feed_version(gh('release', 'download', tag, '-R', REPO, '--pattern', f, '--output', '-'))
            for f in FEEDS if f in attached}

    if sys.argv[1:] == ['needed']:
        needed = any(f not in live or number(version) > number(live[f]) for f in FEEDS)
        print(f'needed={str(needed).lower()}')
        print(f'app {version}; on release {tag}: {live}', file=sys.stderr)
    elif sys.argv[1:] == ['upload']:
        if any(number(version) < number(v) for v in live.values()):
            sys.exit(f'::error::{version} is older than the app already released: {live}')
        files = []
        for pattern in (f'AresMods-{version}-*.dmg', f'AresMods-{version}-*.zip', f'AresMods-Setup-{version}.exe'):
            found = glob.glob(os.path.join(DIST, pattern))
            if len(found) != 1:
                sys.exit(f'::error::expected one {pattern} in dist, found {len(found)}')
            files += found
        feeds = [os.path.join(DIST, f) for f in FEEDS]
        for feed in feeds:
            with open(feed, encoding='utf-8') as f:
                text = f.read()
            if feed_version(text) != version:
                sys.exit(f'::error::{os.path.basename(feed)} is not for {version}')
            for url in re.findall(r'url: *(\S+)', text):
                if url not in [os.path.basename(f) for f in files]:
                    sys.exit(f'::error::{os.path.basename(feed)} points at {url}, which was not built')
        # The feeds go last: once they are up, installed apps start downloading.
        for f in files + feeds:
            gh('release', 'upload', tag, f, '-R', REPO, '--clobber')
            print('attached', os.path.basename(f))
        # Older installers would only be downloaded by mistake.
        keep = {os.path.basename(f) for f in files}
        for name in attached:
            if re.fullmatch(r'AresMods-.*\.(dmg|zip|exe)', name) and name not in keep:
                gh('release', 'delete-asset', tag, name, '-R', REPO, '--yes')
                print('removed', name)
    else:
        sys.exit(__doc__)


if __name__ == '__main__':
    main()
