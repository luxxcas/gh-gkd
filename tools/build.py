#!/usr/bin/env python3
"""Sync shared sources into chromium/ and build Firefox XPI + Chromium CRX3."""
import base64
import hashlib
import io
import json
import shutil
import sys
import zipfile
from pathlib import Path

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

ROOT = Path(__file__).resolve().parent.parent
WORKSPACE = ROOT.parent.parent
SRC = ROOT / "src"
CHROMIUM = SRC / "chromium"
DIST = ROOT / "dist"
SECRETS = WORKSPACE / ".local" / "secrets" / "gh-gkd"
SHARED = ["version.js", "common.js", "probe.js", "core.js", "content.js", "panel.js", "styles.css", "popup.html", "options.html"]
BETA = "0.0.1-beta20"
BASE_VERSION = "0.0.1"
BETA_NUMBER = int(BETA.rsplit("beta", 1)[1])
# `--stable` builds the user-facing stable release; beta builds are internal
# test artifacts and must never advertise themselves through updates.json.
STABLE = "--stable" in sys.argv
RELEASE = BASE_VERSION if STABLE else BETA
# Monotonic numeric version: first beta uses base version, later betas append
# their beta number, and the stable release takes the NEXT slot so browsers
# can always upgrade from the last beta (never a version downgrade).
NUMERIC_VERSION = (f"{BASE_VERSION}.{BETA_NUMBER + 1}" if STABLE
                   else BASE_VERSION if BETA_NUMBER == 1 else f"{BASE_VERSION}.{BETA_NUMBER}")
UPDATE_URL = "https://luxxcas.github.io/gh-gkd/updates.json"
GECKO_ID = "ggkd@luxxcas"
FIREFOX_MIN = "142.0"


def sync_shared():
    shutil.copytree(SRC / "icons", CHROMIUM / "icons", dirs_exist_ok=True)
    for name in SHARED:
        text = (SRC / name).read_text(encoding="utf-8")
        if name.endswith(".html"):
            text = text.replace('<script src="common.js"></script>',
                                '<script src="shim.js"></script>\n  <script src="common.js"></script>', 1)
        (CHROMIUM / name).write_text(text, encoding="utf-8")


def pack_zip(files, base):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for path in sorted(files):
            z.write(path, path.relative_to(base).as_posix())
    return buf.getvalue()


def pb_varint(n):
    out = bytearray()
    while True:
        b = n & 0x7f
        n >>= 7
        out.append(b | (0x80 if n else 0))
        if not n:
            return bytes(out)


def pb_field(tag, data):
    return bytes([tag]) + pb_varint(len(data)) + data


def ensure_key(key_path):
    if key_path.exists():
        return serialization.load_pem_private_key(key_path.read_bytes(), password=None)
    key_path.parent.mkdir(parents=True, exist_ok=True)
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    key_path.write_bytes(private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    ))
    return private_key


def public_key_b64(private_key):
    return base64.b64encode(private_key.public_key().public_bytes(
        encoding=serialization.Encoding.DER,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )).decode("ascii")


def crx3_from_zip(zip_bytes, private_key):
    pub_der = private_key.public_key().public_bytes(
        encoding=serialization.Encoding.DER,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    crx_id = hashlib.sha256(pub_der).digest()[:16]
    signed_data = pb_field(0x0a, crx_id)  # SignedData.crx_id
    signature = private_key.sign(signed_data, padding.PKCS1v15(), hashes.SHA256())
    proof = pb_field(0x0a, pub_der) + pb_field(0x12, signature)
    header = pb_field(0x0a, proof) + pb_field(0x1a, signed_data)
    return b"Cr24" + (3).to_bytes(4, "little") + len(header).to_bytes(4, "little") + header + zip_bytes


def write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main():
    # Keep both manifests on the same monotonic numeric version.
    ff_manifest = json.loads((SRC / "manifest.json").read_text(encoding="utf-8"))
    ff_manifest["version"] = NUMERIC_VERSION
    ff_manifest["browser_specific_settings"]["gecko"]["strict_min_version"] = FIREFOX_MIN
    ff_manifest["browser_specific_settings"]["gecko"].pop("update_url", None)
    write_json(SRC / "manifest.json", ff_manifest)
    # Only stable self-hosted XPI declares update_url, so Firefox never
    # auto-upgrades a user to an internal beta. AMO source never has it.
    self_hosted_manifest = json.loads(json.dumps(ff_manifest))
    if STABLE:
        self_hosted_manifest["browser_specific_settings"]["gecko"]["update_url"] = UPDATE_URL
    # Fixed public key gives unpacked Chromium loads a stable ID across folders,
    # so updating to a new version replaces the existing installation instead of
    # creating a duplicate copy. Store submissions must omit the "key" field.
    private_key = ensure_key(SECRETS / "crx-key.pem")
    cr_manifest = json.loads((CHROMIUM / "manifest.json").read_text(encoding="utf-8"))
    cr_manifest["version"] = NUMERIC_VERSION
    cr_manifest["key"] = public_key_b64(private_key)
    write_json(CHROMIUM / "manifest.json", cr_manifest)
    store_manifest = json.loads(json.dumps(cr_manifest))
    store_manifest.pop("key", None)

    (SRC / "version.js").write_text(
        "/* Generated by tools/build.py; release tag used for display and update checks. */\n"
        f'var GGKD_RELEASE_TAG = "{RELEASE}";\n', encoding="utf-8")
    sync_shared()
    # Guard the probe/core layering: probe.js must load before core.js on both
    # platforms, and must never be injected into page content scripts.
    assert ff_manifest["background"]["scripts"].index("probe.js") < \
        ff_manifest["background"]["scripts"].index("core.js")
    assert "probe.js" not in ff_manifest["content_scripts"][0]["js"]
    assert 'importScripts("version.js", "common.js", "probe.js", "core.js")' in \
        (CHROMIUM / "background.js").read_text(encoding="utf-8")
    DIST.mkdir(exist_ok=True)

    # Only ship runtime files; repo / GitHub Pages helpers stay out of packages.
    firefox_files = [f for f in SRC.rglob("*") if f.is_file() and
                     not f.relative_to(SRC).as_posix().startswith("chromium/")]
    xpi = DIST / f"ggkd-{RELEASE}-firefox.xpi"
    with zipfile.ZipFile(xpi, "w", zipfile.ZIP_DEFLATED) as z:
        for f in firefox_files:
            rel = f.relative_to(SRC).as_posix()
            data = (json.dumps(self_hosted_manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8") \
                if rel == "manifest.json" else f.read_bytes()
            z.writestr(rel, data)

    # AMO submission zip: clean source without self-hosted update_url.
    amo_zip = DIST / f"ggkd-{RELEASE}-firefox-amo.zip"
    with zipfile.ZipFile(amo_zip, "w", zipfile.ZIP_DEFLATED) as z:
        for f in firefox_files:
            z.write(f, f.relative_to(SRC).as_posix())

    # Firefox self-hosted update manifest: ONLY stable releases may publish an
    # entry. Beta builds keep any existing stable entries (or an empty list),
    # so no user is ever auto-upgraded to an internal test build.
    updates_path = ROOT / "updates.json"
    if STABLE:
        xpi_url = f"https://github.com/luxxcas/gh-gkd/releases/download/v{RELEASE}/{xpi.name}"
        updates = [{
            "version": NUMERIC_VERSION,
            "update_link": xpi_url,
            "update_hash": "sha256:" + hashlib.sha256(xpi.read_bytes()).hexdigest(),
            "applications": {"gecko": {"strict_min_version": FIREFOX_MIN}}
        }]
    else:
        existing = json.loads(updates_path.read_text(encoding="utf-8")) if updates_path.exists() else {}
        updates = [u for u in existing.get("addons", {}).get(GECKO_ID, {}).get("updates", [])
                   if "beta" not in u.get("version", "") and "beta" not in u.get("update_link", "")]
    assert all("beta" not in u["version"] and "beta" not in u["update_link"] for u in updates)
    write_json(updates_path, {"addons": {GECKO_ID: {"updates": updates}}})

    chromium_files = [f for f in CHROMIUM.rglob("*") if f.is_file()]
    crx = DIST / f"ggkd-{RELEASE}-chromium.crx"
    crx.write_bytes(crx3_from_zip(pack_zip(chromium_files, CHROMIUM), private_key))
    zip_out = DIST / f"ggkd-{RELEASE}-chromium.zip"
    zip_out.write_bytes(pack_zip(chromium_files, CHROMIUM))
    # Edge / Chrome Web Store submission zip: no "key" (stores assign the ID).
    store_zip = DIST / f"ggkd-{RELEASE}-chromium-store.zip"
    with zipfile.ZipFile(store_zip, "w", zipfile.ZIP_DEFLATED) as z:
        for f in chromium_files:
            rel = f.relative_to(CHROMIUM).as_posix()
            data = (json.dumps(store_manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8") \
                if rel == "manifest.json" else f.read_bytes()
            z.writestr(rel, data)

    for p in (xpi, amo_zip, crx, zip_out, store_zip):
        print(f"built {p.name}: {p.stat().st_size} bytes")
    print(f"numeric version {NUMERIC_VERSION}; chromium files: {len(chromium_files)}, firefox files: {len(firefox_files)}")


if __name__ == "__main__":
    main()
