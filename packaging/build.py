"""Build the unpacked Chromium release using only the Python standard library."""

import base64
import hashlib
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
FILES = (
    "background.js", "popup.html", "popup.js", "popup.discord.js", "popup.skport.js",
    "style.css", "fonts/HarmonyOS-Sans-Regular.ttf", "fonts/HarmonyOS-Sans-Bold.ttf",
    "icons/icon16.png", "icons/icon32.png", "icons/icon48.png", "icons/icon128.png",
    "LICENSE", "PRIVACY.md", "PERMISSIONS.md",
)


def build():
    manifest = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
    # Keep the development checkout's existing identity and browser storage intact.
    manifest["key"] = (ROOT / "packaging/chromium-public-key.txt").read_text().strip()
    key = base64.b64decode(manifest["key"], validate=True)
    extension_id = hashlib.sha256(key).hexdigest()[:32].translate(
        str.maketrans("0123456789abcdef", "abcdefghijklmnop")
    )
    redirect = f"https://{extension_id}.chromiumapp.org/"
    instructions = (ROOT / "packaging/INSTALL.txt").read_text(encoding="utf-8")
    if redirect not in instructions:
        raise ValueError("Check the OAuth redirect in INSTALL.txt before releasing")
    del manifest["browser_specific_settings"]
    del manifest["background"]["scripts"]
    manifest["host_permissions"].remove("https://*.allizom.org/*")

    entries = {name: (ROOT / name).read_bytes() for name in FILES}
    entries["manifest.json"] = (json.dumps(manifest, indent=2) + "\n").encode()
    entries["INSTALL.txt"] = instructions.encode()
    archive = ROOT / "dist" / f"ForgeField-{manifest['version']}-Chromium.zip"
    archive.parent.mkdir(exist_ok=True)
    with ZipFile(archive, "w") as out:
        for name, data in entries.items():
            info = ZipInfo(name)
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            out.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=9)
    with ZipFile(archive) as check:
        if check.testzip() or set(check.namelist()) != set(entries):
            raise ValueError("Archive verification failed")
    print(archive)
    print("SHA256", hashlib.sha256(archive.read_bytes()).hexdigest())
    print("OAuth redirect", redirect)


if __name__ == "__main__":
    build()
