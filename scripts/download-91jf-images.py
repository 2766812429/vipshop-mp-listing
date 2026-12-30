#!/usr/bin/env python3
"""下载 91 家纺“本商品图下载”图片包并复用本地缓存。"""

from __future__ import annotations

import argparse
import html
import json
import re
import urllib.request
import zipfile
from pathlib import Path


UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36"
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp"}


def get(url: str, referer: str | None = None) -> bytes:
    headers = {"User-Agent": UA}
    if referer:
        headers["Referer"] = referer
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=90) as response:
        return response.read()


def find_goods_id(page: str) -> str:
    patterns = [
        r'<div[^>]+name=["\']init\[\]["\'][^>]+type=["\']goodsid["\'][^>]*>(.*?)</div>',
        r"/excel/goods/export/(\d+)",
        r"\bgoodsid\s*=\s*[\"']?(\d+)",
    ]
    for pattern in patterns:
        match = re.search(pattern, page, re.I | re.S)
        if match:
            digits = re.search(r"\d+", html.unescape(match.group(1)))
            if digits:
                return digits.group(0)
    raise RuntimeError("商品页未找到 91 家纺数字 SPU 编码")


def decoded_name(info: zipfile.ZipInfo) -> str:
    name = info.filename
    try:
        # ZIP 的中文名通常带 UTF-8 标志，Python 已正确解码。仅对可疑乱码回退 GBK。
        if "\ufffd" in name:
            return name.encode("cp437").decode("gbk")
    except (UnicodeEncodeError, UnicodeDecodeError):
        pass
    return name


def classify(name: str) -> str:
    if "详情" in name:
        return "detail"
    if "颜色" in name or "色图" in name or "规格图" in name:
        return "sku"
    if "主图" in name:
        return "main"
    return "detail"


def main() -> int:
    parser = argparse.ArgumentParser(description="下载 91 家纺本商品图片 ZIP")
    parser.add_argument("url", help="91 家纺商品详情页 URL")
    parser.add_argument("--out", required=True, help="输出商品目录，例如 product-images/P01/91jf")
    parser.add_argument("--force", action="store_true", help="忽略本地 manifest，重新下载")
    args = parser.parse_args()

    out = Path(args.out).resolve()
    manifest_path = out / ".91jf-download.json"
    if manifest_path.exists() and not args.force:
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            files = [out / item["path"] for item in manifest.get("files", [])]
            if manifest.get("source") == args.url and files and all(f.is_file() for f in files):
                print(json.dumps({"ok": True, "cached": True, **manifest}, ensure_ascii=False))
                return 0
        except (OSError, json.JSONDecodeError, KeyError, TypeError):
            pass

    page = get(args.url).decode("utf-8", "ignore")
    gid = find_goods_id(page)
    zip_url = f"https://zip.91jf.com/{gid}"
    payload = get(zip_url, args.url)
    out.mkdir(parents=True, exist_ok=True)

    counts = {"main": 0, "sku": 0, "detail": 0}
    files = []
    with zipfile.ZipFile(__import__("io").BytesIO(payload)) as archive:
        members = []
        for info in archive.infolist():
            if info.is_dir() or Path(info.filename).suffix.lower() not in IMAGE_EXTS:
                continue
            members.append((info, decoded_name(info)))
        if not members:
            raise RuntimeError("91 家纺图片 ZIP 中没有可用图片")

        # 所有条目使用新文件名，只覆盖本脚本上次生成且 manifest 登记的文件。
        for info, source_name in members:
            kind = classify(source_name)
            counts[kind] += 1
            suffix = Path(source_name).suffix.lower()
            if suffix == ".jpeg":
                suffix = ".jpg"
            filename = f"91jf-{kind}-{counts[kind]:02d}{suffix}"
            kind_dir = out / kind
            kind_dir.mkdir(parents=True, exist_ok=True)
            dest = kind_dir / filename
            dest.write_bytes(archive.read(info))
            files.append({"path": f"{kind}/{filename}", "source": source_name, "kind": kind})

    if manifest_path.exists():
        try:
            old = json.loads(manifest_path.read_text(encoding="utf-8"))
            current = {x["path"] for x in files}
            for item in old.get("files", []):
                if item.get("path") not in current:
                    (out / item["path"]).unlink(missing_ok=True)
        except (OSError, json.JSONDecodeError, KeyError, TypeError):
            pass
    manifest = {"source": args.url, "goodsId": gid, "zipUrl": zip_url, "files": files, "counts": counts}
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"ok": True, "cached": False, **manifest}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
