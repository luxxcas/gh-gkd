#!/usr/bin/env python3
"""Submit GGKD to Firefox Add-ons (AMO) via the official API v5.

Credentials are read from .local/secrets/gh-gkd/amo.json ({"issuer": ..., "secret": ...})
or the AMO_JWT_ISSUER / AMO_JWT_SECRET environment variables. Never logged or printed.

Usage:
    python tools/amo_submit.py --channel listed                 # first-time creation only
    python tools/amo_submit.py --channel listed --update        # new version for existing listed add-on
    python tools/amo_submit.py --channel unlisted --update      # new version for existing unlisted add-on
    python tools/amo_submit.py --channel listed --update --download-signed
"""
import argparse
import base64
import hashlib
import hmac
import io
import json
import os
import re
import sys
import time
import uuid
import zipfile
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent
WORKSPACE = ROOT.parent.parent
SECRETS = WORKSPACE / ".local" / "secrets" / "gh-gkd" / "amo.json"
API = "https://addons.mozilla.org/api/v5"
PRIVACY_URL = "https://luxxcas.github.io/gh-gkd/privacy.html"
UPDATE_URL = "https://luxxcas.github.io/gh-gkd/updates.json"
LISTED_ADDON_ID = 3191033   # ggkd@luxxcas, Firefox AMO listed
UNLISTED_ADDON_ID = 3191059  # ggkd-sideload@luxxcas, self-distribution signing only

SUMMARY = "点击 GitHub 下载链接自动换用加速源，支持测速优选与复制链接；不收集、不上传任何浏览记录。"
DESCRIPTION = """**GGKD · GitHub 下载加速**

点一下 GitHub 下载链接，自动换用更快的线路；不用改链接，也不用开代理。

**它能帮你做什么**
- 一键加速：在 GitHub 页面点击 Release 附件、源码 ZIP / TAR.GZ 等下载链接，自动换成加速地址交给浏览器下载，并顺手复制加速链接，方便粘贴到下载工具里。
- 自动挑最快的线路：点一下「测速并优选」，实测每条线路当前速度并自动选中最快的一条；也可只测某一条、拖动排序或添加自己的线路。
- 按习惯来点：默认「加速下载 + 复制链接」，也能改成「仅加速下载」或「仅复制链接」；按住 Ctrl / Shift / Alt（Mac 为 ⌘ / ⇧ / ⌥）再点，临时走原始直链。
- 用着省心：亮色 / 暗色主题、最近 8 条加速记录、配置导出与导入。

**隐私说明**：不收集、不上传任何浏览记录或个人信息；设置与最近 8 条记录仅保存在本机浏览器，可随时清空。请勿用它下载私有仓库或携带账号凭据的文件。

常见问题与完整说明见 [项目主页](https://github.com/luxxcas/gh-gkd)。"""

APPROVAL_NOTES = """无需登录账号或后端服务。打开任意 GitHub 公开仓库的 Releases 页面，点击附件下载链接即可验证加速替换；弹窗内「测速并优选」可验证线路测速；按住 Ctrl / Shift / Alt 点击可临时走原始直链。
内容脚本匹配 <all_urls> 仅用于识别 GitHub 下载链接及其跳转链路（涉及 github.com、objects.githubusercontent.com 等多个域名，且用户可自定义加速线路域名），不读取或上传其他网页内容；menus 用于右键菜单，clipboardWrite 用于复制加速链接，storage 仅本地保存设置与最近 8 条记录。清单已声明 data_collection_permissions.required: ["none"]。
隐私政策：https://luxxcas.github.io/gh-gkd/privacy.html"""

PRIVACY_TEXT = """GGKD 是一款帮助用户加速下载 GitHub 公开文件的浏览器扩展。我们坚持最少数据处理原则：不收集、不上传任何个人信息、账号信息或浏览记录。

只留在设备上的信息：使用设置（是否启用加速、下载行为、加速源列表与排序、测速结果）与最近 8 条加速转换记录（文件名、线路与时间），仅保存在本机浏览器扩展存储中，可随时清空，卸载即删除。

使用时的网络请求：点击下载时，浏览器按用户所选线路向该公开加速服务请求对应的公开文件；手动测速时向各线路请求少量公开测试文件；检查更新时访问 GitHub 公开 Releases。以上均由用户主动触发，扩展自身没有服务器、不统计、不记录这些请求，也不附带用户身份信息。请勿用它下载私有仓库或携带账号凭据的文件。

我们不使用 Cookie，不接入统计或广告服务，不从网络下载脚本执行，不读取、不保存、不上传浏览记录或表单内容。

政策更新与联系：https://github.com/luxxcas/gh-gkd/issues"""


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def current_release() -> str:
    """Read the user-facing release tag produced by tools/build.py (version.js)."""
    text = (ROOT / "src" / "version.js").read_text(encoding="utf-8")
    m = re.search(r'GGKD_RELEASE_TAG\s*=\s*"([^"]+)"', text)
    return (m.group(1) if m else "0.0.1").lstrip("v")


def load_credentials():
    issuer = os.environ.get("AMO_JWT_ISSUER")
    secret = os.environ.get("AMO_JWT_SECRET")
    if not issuer or not secret:
        if not SECRETS.exists():
            raise SystemExit(f"未找到 AMO 凭据：请创建 {SECRETS} 或设置 AMO_JWT_ISSUER / AMO_JWT_SECRET")
        cfg = json.loads(SECRETS.read_text(encoding="utf-8"))
        issuer, secret = cfg.get("issuer"), cfg.get("secret")
    if not issuer or not secret:
        raise SystemExit("AMO 凭据缺少 issuer 或 secret")
    return issuer, secret


def make_jwt(issuer: str, secret: str) -> str:
    now = int(time.time())
    header = b64url(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode())
    payload = b64url(json.dumps({
        "iss": issuer,
        "jti": str(uuid.uuid4()),
        "iat": now,
        "exp": now + 120,
    }, separators=(",", ":")).encode())
    signing_input = f"{header}.{payload}".encode("ascii")
    sig = b64url(hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).digest())
    return f"{header}.{payload}.{sig}"


def session(issuer, secret):
    s = requests.Session()
    s.headers.update({"Authorization": "JWT " + make_jwt(issuer, secret), "User-Agent": "ggkd-release/1.0"})
    return s


def call(s, method, path, *, json_body=None, files=None, data=None, expect=(200, 201, 202)):
    url = API + path
    if time.time() - call.issued_at > 90:
        s.headers["Authorization"] = "JWT " + make_jwt(call.issuer, call.secret)
        call.issued_at = time.time()
    last_err = None
    for attempt in range(3):
        try:
            if json_body is not None:
                r = s.request(method, url, json=json_body, timeout=30)
            else:
                r = s.request(method, url, files=files, data=data, timeout=60)
            break
        except requests.exceptions.ConnectionError as exc:
            last_err = exc
            if attempt == 2:
                raise
            time.sleep(2)
    if r.status_code not in expect:
        raise RuntimeError(f"{method} {path} -> {r.status_code}: {r.text[:1500]}")
    return r.json() if r.content else {}


call.issued_at = 0.0
call.issuer = ""
call.secret = ""


def upload(s, package: Path, channel: str) -> dict:
    print(f"上传 {package.name}（channel={channel}）...")
    with package.open("rb") as f:
        res = call(s, "POST", "/addons/upload/", files={"upload": (package.name, f, "application/zip")},
                   data={"channel": channel})
    uid = res["uuid"]
    for _ in range(60):
        info = call(s, "GET", f"/addons/upload/{uid}/")
        if info.get("processed"):
            break
        time.sleep(2)
    else:
        raise RuntimeError("等待验证超时")
    val = info.get("validation") or {}
    messages = val.get("messages") or []
    counts = {}
    for m in messages:
        k = m.get("level", "?")
        counts[k] = counts.get(k, 0) + 1
    print(f"验证结果：valid={info.get('valid')}，messages={counts}")
    for m in messages[:12]:
        if m.get("level") in ("error", "warning"):
            print(f"  [{m.get('level')}] {m.get('message')}")
    if not info.get("valid"):
        raise RuntimeError("AMO 验证未通过，未创建扩展")
    return info


def package_version(package: Path) -> str:
    with zipfile.ZipFile(package) as z:
        return json.loads(z.read("manifest.json"))["version"]


def list_versions(s, addon_id: int):
    return call(s, "GET", f"/addons/addon/{addon_id}/versions/?filter=all_with_unlisted").get("results", [])


def download_signed(s, addon_id: int, version: str, out: Path, wait: int = 180):
    """Download the AMO-signed file for a listed version when available."""
    deadline = time.time() + wait
    while time.time() < deadline:
        for v in list_versions(s, addon_id):
            if v.get("version") != version:
                continue
            for fl in v.get("files", []):
                url = fl.get("url")
                if url and fl.get("status") == "public":
                    r = s.get(url, timeout=45)
                    if r.ok and "META-INF/mozilla.rsa" in zipfile.ZipFile(io.BytesIO(r.content)).namelist():
                        out.write_bytes(r.content)
                        print(f"签名包已保存：{out.name}  sha256:{hashlib.sha256(r.content).hexdigest()}")
                        return True
        time.sleep(5)
    print(f"签名文件尚未就绪（版本 {version}），稍后重跑本脚本即可", file=sys.stderr)
    return False


def update_existing(s, channel: str, package: Path, addon_id: int, release: str, download: bool, wait: int):
    up = upload(s, package, channel)
    upload_uuid = up["uuid"]
    version = package_version(package)
    existing = list_versions(s, addon_id)
    if any(v.get("version") == version for v in existing):
        print(f"版本 {version} 已存在于条目 {addon_id}，跳过新版本提交")
    else:
        version_body = {"upload": upload_uuid, "approval_notes": APPROVAL_NOTES}
        if channel == "listed":
            version_body["license"] = "GPL-3.0-only"
        call(s, "POST", f"/addons/addon/{addon_id}/versions/", json_body=version_body)
        print(f"已为新版本 {version} 提交到条目 {addon_id}（channel={channel}）")
    if download:
        out = ROOT / "dist" / (f"ggkd-{release}-firefox-listed-signed.xpi"
                               if channel == "listed" else f"ggkd-{release}-firefox-sideload-signed.xpi")
        download_signed(s, addon_id, version, out, wait)
    return version


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--channel", choices=("listed", "unlisted"), default="listed")
    ap.add_argument("--release", default=None, help="对外版本号（不含 v），默认读取 version.js")
    ap.add_argument("--update", action="store_true", help="给已有条目提交新版本，而不是首次创建")
    ap.add_argument("--addon-id", type=int, default=None, help="覆盖默认 AMO 条目 ID")
    ap.add_argument("--download-signed", action="store_true", help="更新模式下等待并下载签名文件到 dist/")
    ap.add_argument("--wait", type=int, default=180, help="等待签名文件的秒数")
    args = ap.parse_args()

    release = args.release or current_release()
    channel = args.channel
    addon_id = args.addon_id or (LISTED_ADDON_ID if channel == "listed" else UNLISTED_ADDON_ID)
    package = ROOT / "dist" / (f"ggkd-{release}-firefox-amo.zip" if channel == "listed"
                               else f"ggkd-{release}-firefox.xpi")
    if not package.exists():
        raise SystemExit(f"找不到提交包：{package}（先运行 tools/build.py）")

    issuer, secret = load_credentials()
    call.issuer, call.secret, call.issued_at = issuer, secret, time.time()
    s = session(issuer, secret)

    profile = call(s, "GET", "/accounts/profile/")
    print(f"已认证：{profile.get('display_name') or profile.get('email') or profile.get('username')}")

    if args.update:
        version = update_existing(s, channel, package, addon_id, release, args.download_signed, args.wait)
        print(f"开发者后台：https://addons.mozilla.org/developers/addon/{addon_id}/edit")
        if channel == "listed":
            print(f"商店页面：https://addons.mozilla.org/firefox/addon/ggkd/")
        return

    up = upload(s, package, channel)
    upload_uuid = up["uuid"]

    version = {"upload": upload_uuid, "approval_notes": APPROVAL_NOTES}
    payload = {
        "default_locale": "zh-CN",
        "slug": "ggkd",
        "name": {"zh-CN": "GGKD"},
        "summary": {"zh-CN": SUMMARY},
        "description": {"zh-CN": DESCRIPTION},
        "homepage": {"zh-CN": "https://github.com/luxxcas/gh-gkd"},
        "categories": {"firefox": ["web-development", "download-management"]},
        "tags": ["download"],
        "is_experimental": False,
        "requires_payment": False,
        "version": version,
    }
    if channel == "listed":
        version["license"] = "GPL-3.0-only"
    else:
        # unlisted add-ons require no listing metadata
        payload = {"version": version}

    print("创建 AMO 扩展...")
    addon = call(s, "POST", "/addons/addon/", json_body=payload)
    addon_id = addon["id"]
    guid = addon.get("guid")
    slug = addon.get("slug")
    print(f"已创建：id={addon_id} guid={guid} slug={slug}")

    if channel == "listed":
        icon = ROOT / "store" / "icon-300.png"
        with icon.open("rb") as f:
            call(s, "PATCH", f"/addons/addon/{addon_id}/", files={"icon": (icon.name, f, "image/png")})
        print("已上传图标")
        preview = ROOT / "store" / "ggkd-1280x800.png"
        with preview.open("rb") as f:
            call(s, "POST", f"/addons/addon/{addon_id}/previews/",
                 files={"image": (preview.name, f, "image/png")})
        print("已上传预览截图")
        call(s, "PATCH", f"/addons/addon/{addon_id}/", json_body={
            "support_url": {"zh-CN": "https://github.com/luxxcas/gh-gkd/issues"},
        })
        call(s, "PATCH", f"/addons/addon/{addon_id}/eula_policy/",
             json_body={"privacy_policy": {"zh-CN": PRIVACY_TEXT, "en-US": PRIVACY_TEXT}})
        print(f"已填写支持网址与隐私政策（公开页：{PRIVACY_URL}）")

    for v in list_versions(s, addon_id):
        for fl in v.get("files", []):
            print(f"签名文件：{v.get('version')} {fl.get('url')}")
    print(f"开发者后台：https://addons.mozilla.org/developers/addon/{slug}/edit")
    if channel == "listed":
        print(f"商店页面：https://addons.mozilla.org/firefox/addon/{slug}/")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"失败：{exc}", file=sys.stderr)
        sys.exit(1)
