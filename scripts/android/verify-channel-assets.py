"""Compare the logical assets served by the signed APK with both Vite builds."""
import hashlib
import json
from pathlib import Path
import sys
from zipfile import ZipFile


def digest(stream):
    result = hashlib.sha256()
    for block in iter(lambda: stream.read(1024 * 1024), b""):
        result.update(block)
    return result.digest()


def verify(directory, apk_path, stable_rev, preview_rev):
    with ZipFile(apk_path) as apk:
        aliases = set(json.loads(apk.read("assets/channel-assets.json")))
        seen_aliases = set()
        checked = 0
        for path in directory.rglob("*"):
            if not path.is_file():
                continue
            relative = path.relative_to(directory).as_posix()
            key = "/" + relative
            asset = "assets/public/" + relative
            if key in aliases:
                if not key.startswith("/canary/") or asset in apk.NameToInfo:
                    raise ValueError(f"Invalid shared path {key}")
                seen_aliases.add(key)
                asset = "assets/public/" + relative.removeprefix("canary/")
            with path.open("rb") as source, apk.open(asset) as packaged:
                if digest(source) != digest(packaged):
                    raise ValueError(f"Content differs at {key}")
            checked += 1
        if not aliases or aliases != seen_aliases:
            raise ValueError("Incomplete shared asset index")
        for channel, prefix, revision in (("stable", "", stable_rev), ("canary", "canary/", preview_rev)):
            html = apk.read(f"assets/public/{prefix}index.html").decode()
            if (f'data-channel="{channel}"' not in html or 'data-canary-host="localhost"' not in html
                    or revision[:7] not in html or f'src="/{prefix}assets/build/' not in html):
                raise ValueError(f"Wrong {channel} entry or revision")
        print(f"Verified {checked} files across both frontends, including {len(aliases)} shared aliases")


if __name__ == "__main__":
    verify(Path(sys.argv[1]), *sys.argv[2:])
