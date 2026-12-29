#!/usr/bin/env python3
"""Sync shared sources into chromium/ and build Firefox XPI + Chromium CRX3."""
import base64
import hashlib
import io
import json
import shutil
import zipfile
from pathlib import Path

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

ROOT = Path(__file__).resolve().parent.parent
WORKSPACE = ROOT.parent.parent
CHROMIUM = ROOT / "chromium"
DIST = ROOT / "dist"
SECRETS = WORKSPACE / ".local" / "secrets" / "gh-gkd"
SHARED = ["common.js", "core.js", "content.js", "panel.js", "styles.css", "popup.html", "options.html"]
VERSION = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))["version"]
BETA = "2.1.0-beta10"


def sync_shared():
    shutil.copytree(ROOT / "icons", CHROMIUM / "icons", dirs_exist_ok=True)
    for name in SHARED:
        src = (ROOT / name).read_text(encoding="utf-8")
        if name.endswith(".html"):
            src = src.replace('<script src="common.js"></script>',
                              '<script src="shim.js"></script>\n  <script src="common.js"></script>', 1)
        (CHROMIUM / name).write_text(src, encoding="utf-8")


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


def crx3_from_zip(zip_bytes, key_path):
    if key_path.exists():
        private_key = serialization.load_pem_private_key(key_path.read_bytes(), password=None)
    else:
        key_path.parent.mkdir(parents=True, exist_ok=True)
        private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        key_path.write_bytes(private_key.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.PKCS8,
            encryption_algorithm=serialization.NoEncryption(),
        ))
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


def main():
    assert VERSION == "2.1.0"
    sync_shared()
    DIST.mkdir(exist_ok=True)

    firefox_files = [f for f in ROOT.rglob("*") if f.is_file() and
                     not f.relative_to(ROOT).as_posix().startswith(("chromium/", "dist/", "tests/", "tools/"))]
    xpi = DIST / f"ggkd-{BETA}-firefox.xpi"
    xpi.write_bytes(pack_zip(firefox_files, ROOT))

    chromium_files = [f for f in CHROMIUM.rglob("*") if f.is_file()]
    key = SECRETS / "crx-key.pem"
    crx = DIST / f"ggkd-{BETA}-chromium.crx"
    crx.write_bytes(crx3_from_zip(pack_zip(chromium_files, CHROMIUM), key))
    zip_out = DIST / f"ggkd-{BETA}-chromium.zip"
    zip_out.write_bytes(pack_zip(chromium_files, CHROMIUM))

    for p in (xpi, crx, zip_out):
        print(f"built {p.name}: {p.stat().st_size} bytes")
    print(f"chromium files: {len(chromium_files)}, firefox files: {len(firefox_files)}")


if __name__ == "__main__":
    main()
