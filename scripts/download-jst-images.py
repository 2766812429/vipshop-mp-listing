#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Download Jushuitan product images (main/sku/detail) from jst.json and optionally run vip-image-prep.py.

Supports --ids P01,P02,P03 so parallel subagents can run on disjoint slices cleanly.
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import urllib.request
from pathlib import Path

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    "Referer": "https://pinpai-tckvq0jm.scm121.com/",
}


def download(url: str, dst: Path, retries: int = 2) -> bool:
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.exists() and dst.stat().st_size > 1000:
        return True
    for _ in range(retries):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=20) as resp:
                dst.write_bytes(resp.read())
            return True
        except Exception as e:
            last_err = e
    print(f"  FAIL {dst.name}: {last_err}")
    return False


def main() -> int:
    ap = argparse.ArgumentParser(description="Download Jushuitan images from jst.json (supports --ids slicing)")
    ap.add_argument("--jst", required=True, help="Path to jst.json")
    ap.add_argument("--out-dir", required=True, help="Target product-images root directory")
    ap.add_argument("--ids", default="", help="Comma-separated product IDs to download (default: all)")
    ap.add_argument("--prep", action="store_true", help="Automatically run vip-image-prep.py on each downloaded product")
    args = ap.parse_args()

    data = json.loads(Path(args.jst).read_text(encoding="utf-8"))
    out_root = Path(args.out_dir)
    only_ids = {x.strip() for x in args.ids.split(",") if x.strip()} if args.ids else None
    prep_script = Path(__file__).with_name("vip-image-prep.py")

    for d in data:
        pid = d["id"]
        if only_ids and pid not in only_ids:
            continue
        pdir = out_root / pid
        colors = d.get("colorImgs", [])
        main_imgs = d.get("mainImgs", [])
        detail_imgs = d.get("detailImgs", [])

        ok_m = sum(download(u, pdir / "main" / f"main-{i+1:02d}.jpg") for i, u in enumerate(main_imgs))
        ok_s = sum(download(c["img"], pdir / "sku" / f"sku-{i+1:02d}.jpg") for i, c in enumerate(colors))
        ok_d = sum(download(u, pdir / "detail" / f"detail-{i+1:02d}.jpg") for i, u in enumerate(detail_imgs))
        print(f"[{pid}] downloaded: main={ok_m}/{len(main_imgs)} sku={ok_s}/{len(colors)} detail={ok_d}/{len(detail_imgs)}")

        if args.prep and prep_script.exists():
            subprocess.run([sys.executable, str(prep_script), str(pdir)], check=False)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
