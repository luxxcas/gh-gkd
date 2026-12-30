#!/usr/bin/env python3
"""Sign GGKD's self-distribution (unlisted) Firefox package via AMO API v5.

The unlisted add-on uses a dedicated GUID (ggkd-sideload@luxxcas) so its
version numbers always match the store build and signing never waits for
listed review. The signed package keeps the self-hosted update_url so
Firefox users can auto-update from GitHub Pages.

Two deterministic subcommands separate ownership:
    sign     (development task)  -> build unlisted package, get Mozilla signature, save to dist/
    publish  (maintenance task)  -> upload signed xpi to GitHub Release + update updates.json

AMO credentials are only needed by `sign`; GITHUB_TOKEN is only needed by `publish`.
Neither command performs the other one's job.

Usage:
    python tools/amo_sideload.py sign [--release 0.0.1] [--wait 180]
    GITHUB_TOKEN=... python tools/amo_sideload.py publish [--release 0.0.1]
"""
import argparse
import base64
import hashlib
import io
import json
import os
import sys
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

import requests

import amo_submit as amo

ROOT = Path(__file__).resolve().parent.parent
GUID = "ggkd-sideload@luxxcas"
REPO = "luxxcas/gh-gkd"
GITHUB_API = "https://api.github.com"
GITHUB_UPLOADS = "https://uploads.github.com"


def gh_api(token, path, method="GET", body=None, content_type="application/json", host=GITHUB_API):
    """GitHub REST call with direct-connect fallback when the local proxy returns 502."""
    data = None if body is None else (body if isinstance(body, bytes) else json.dumps(body).encode())
    headers = {
        "Authorization": "Bearer " + token,
        "Accept": "application/vnd.github+json",
        "User-Agent": "ggkd-release/1.0",
        "Content-Type": content_type,
    }
    last = None
    for opener in (urllib.request.build_opener(), urllib.request.build_opener(urllib.request.ProxyHandler({}))):
        try:
            req = urllib.request.Request(host + path, data=data, method=method, headers=headers)
            with opener.open(req, timeout=60) as resp:
                raw = resp.read().decode()
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as exc:
            last = exc
            if exc.code < 500:
                raise
        except urllib.error.URLError as exc:
            last = exc
    raise last


def make_sideload_package(src: Path) -> bytes:
    with zipfile.ZipFile(src) as z:
        manifest = json.loads(z.read("manifest.json"))
        manifest["browser_specific_settings"]["gecko"]["id"] = GUID
        assert "update_url" in manifest["browser_specific_settings"]["gecko"], \
            "Self-distribution package must keep update_url for auto-updates"
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as out:
            for name in z.namelist():
                data = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode() \
                    if name == "manifest.json" else z.read(name)
                out.writestr(name, data)
    return buf.getvalue()


def is_signed(data: bytes) -> bool:
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        return "META-INF/mozilla.rsa" in z.namelist()


def inspect_signed(data: bytes):
    """Return (guid, version, min_version) from a signed self-distribution xpi."""
    assert is_signed(data), "Not a Mozilla-signed xpi (missing META-INF/mozilla.rsa)"
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        manifest = json.loads(z.read("manifest.json"))
    gecko = manifest["browser_specific_settings"]["gecko"]
    assert gecko["id"] == GUID, f"Unexpected GUID: {gecko['id']}"
    assert gecko.get("update_url") == amo.UPDATE_URL, "Signed package must keep the fixed update_url"
    return gecko["id"], manifest["version"], gecko["strict_min_version"]


def fetch_signed(session, addon_id: int, version: str):
    """AMO's is_mozilla_signed_extension flag may lag behind the signed file."""
    url = None
    for _ in range(5):
        try:
            res = amo.call(session, "GET", f"/addons/addon/{addon_id}/versions/?filter=all_with_unlisted")
            for v in res.get("results", []):
                if v.get("version") == version:
                    f = v.get("file") or {}
                    if f.get("status") == "public" and f.get("url"):
                        url = f["url"]
                    break
            break
        except requests.exceptions.RequestException:
            time.sleep(2)
    if not url:
        return None
    for _ in range(5):
        try:
            r = session.get(url, timeout=45)
            if r.ok and is_signed(r.content):
                return r.content
        except requests.exceptions.RequestException:
            pass
        time.sleep(2)
    return None


def sign(args):
    issuer, secret = amo.load_credentials()
    amo.call.issuer, amo.call.secret, amo.call.issued_at = issuer, secret, time.time()
    s = amo.session(issuer, secret)

    src = ROOT / "dist" / f"ggkd-{args.release}-firefox.xpi"
    data = make_sideload_package(src)
    manifest = json.loads(zipfile.ZipFile(io.BytesIO(data)).read("manifest.json"))
    version = manifest["version"]
    print(f"打包完成：{src.name}（GUID={GUID}，版本={version}）")

    up = amo.call(s, "POST", "/addons/upload/",
                  files={"upload": (f"ggkd-{args.release}-firefox-sideload.xpi", data, "application/x-xpinstall")},
                  data={"channel": "unlisted"})
    uid = up["uuid"]
    for _ in range(60):
        info = amo.call(s, "GET", f"/addons/upload/{uid}/")
        if info.get("processed"):
            break
        time.sleep(2)
    if not info.get("valid"):
        raise RuntimeError(f"AMO 校验未通过：{json.dumps(info.get('validation'), ensure_ascii=False)[:1000]}")
    print("AMO 自动校验通过（0 error / 0 warning）")

    try:
        addon = amo.call(s, "GET", f"/addons/addon/{GUID}/")
        addon_id = addon["id"]
        latest = amo.call(s, "GET", f"/addons/addon/{addon_id}/versions/?filter=all_with_unlisted")
        if any(v.get("version") == version for v in latest.get("results", [])):
            print(f"版本 {version} 已存在，直接下载签名包")
        else:
            amo.call(s, "POST", f"/addons/addon/{addon_id}/versions/",
                     json_body={"upload": uid, "approval_notes": amo.APPROVAL_NOTES})
            print(f"已提交新版本 {version} 到自分发条目 {addon_id}")
    except RuntimeError as exc:
        if "404" not in str(exc):
            raise
        payload = {
            "default_locale": "zh-CN",
            "name": {"zh-CN": "GGKD（自分发签名版）"},
            "summary": {"zh-CN": amo.SUMMARY},
            "description": {"zh-CN": amo.DESCRIPTION},
            "homepage": {"zh-CN": "https://github.com/luxxcas/gh-gkd"},
            "is_experimental": False,
            "requires_payment": False,
            "version": {"upload": uid, "license": "GPL-3.0-only", "approval_notes": amo.APPROVAL_NOTES},
        }
        addon = amo.call(s, "POST", "/addons/addon/", json_body=payload)
        addon_id = addon["id"]
        print(f"已创建自分发条目 {addon_id}（GUID={addon['guid']}）")

    signed = None
    deadline = time.time() + args.wait
    while time.time() < deadline:
        signed = fetch_signed(s, addon_id, version)
        if signed:
            break
        time.sleep(5)
    if not signed:
        print(f"签名尚未完成（版本 {version} 在审查队列），稍后重跑 sign 即可下载签名包", file=sys.stderr)
        return 1

    filename = f"ggkd-{args.release}-firefox-sideload-signed.xpi"
    out = ROOT / "dist" / filename
    out.write_bytes(signed)
    print(f"签名包已保存：{out.name}  sha256:{hashlib.sha256(signed).hexdigest()}")
    print("下一步：把版本号与 SHA256 交给维护侧，由维护侧运行 publish")
    return 0


def publish(args):
    token = args.token or os.environ.get("GITHUB_TOKEN")
    if not token:
        raise SystemExit("需要 --token 或 GITHUB_TOKEN 环境变量才能发布到 GitHub Release")
    filename = f"ggkd-{args.release}-firefox-sideload-signed.xpi"
    signed = (ROOT / "dist" / filename).read_bytes()
    _, version, min_version = inspect_signed(signed)
    sha256 = "sha256:" + hashlib.sha256(signed).hexdigest()

    rel = gh_api(token, "/releases/latest")
    existing = gh_api(token, f"/releases/{rel['id']}/assets")
    for asset in existing:
        if asset["name"] == filename:
            gh_api(token, f"/releases/assets/{asset['id']}", method="DELETE")
            break
    uploaded = gh_api(token, f"/releases/{rel['id']}/assets?name={filename}",
                      method="POST", body=signed, content_type="application/octet-stream",
                      host=GITHUB_UPLOADS)
    link = uploaded["browser_download_url"]
    updates = {"addons": {GUID: {"updates": [{
        "version": version,
        "update_link": link,
        "update_hash": sha256,
        "applications": {"gecko": {"strict_min_version": min_version}},
    }]}}}
    write_json = json.dumps(updates, ensure_ascii=False, indent=2) + "\n"
    (ROOT / "updates.json").write_text(write_json, encoding="utf-8")
    cur = gh_api(token, "/contents/updates.json")
    gh_api(token, "/contents/updates.json", method="PUT", body={
        "message": f"release: point updates.json to signed {version} sideload xpi",
        "content": base64.b64encode(write_json.encode("utf-8")).decode(),
        "sha": cur["sha"],
        "branch": "main",
    })
    print(f"Release 已更新：{link}")
    print(f"updates.json 已同步：version={version} sha256={sha256}")
    return 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="command", required=True)
    p_sign = sub.add_parser("sign", help="[开发侧] 提交 unlisted 签名并取得 Mozilla 签名包")
    p_sign.add_argument("--release", default=amo.current_release(), help="对外版本号（不含 v），如 0.0.1")
    p_sign.add_argument("--wait", type=int, default=180, help="等待 AMO 签名的秒数")
    p_pub = sub.add_parser("publish", help="[维护侧] 把已签名包发布到 Release 并更新 updates.json")
    p_pub.add_argument("--release", default=amo.current_release(), help="对外版本号（不含 v），如 0.0.1")
    p_pub.add_argument("--token", help="GitHub PAT；默认读 GITHUB_TOKEN 环境变量")
    args = ap.parse_args()
    return sign(args) if args.command == "sign" else publish(args)


if __name__ == "__main__":
    sys.exit(main())
