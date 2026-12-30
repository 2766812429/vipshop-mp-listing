#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""图搜缓存 → product-images/<P>/tb（零浏览器、零淘宝访问）。

2026-12-22 糖墩墩上架6 复盘新增：同款重上先查本地图搜缓存
`~/.vipshop-listing-cache/hunt/<cacheKey>/`（worker-image-hunt 下载留下的 meta.json + media/{main,sku,detail}），
命中就把素材复制到 <BASE>/product-images/<name>/tb/，并写 image-hunt-result.json 的 cacheHit 记录。

用法：
  py -3 hunt-cache-to-tb.py "<BASE>" [--names P01,P02] [--dry-run]
之后重跑 table-to-config.py 会把 tb 图带进 displayFiles/detailFiles
（详情想剔促销条/残图：写 work/detail-exclude.json = {"P01":[1,4]}，1 起始序号）。
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
from pathlib import Path

EXTS = (".jpg", ".jpeg")


def cache_root() -> Path:
    env = os.environ.get("VIP_HUNT_CACHE")
    return Path(env) if env else Path.home() / ".vipshop-listing-cache" / "hunt"


def list_jpg(d: Path) -> list[Path]:
    if not d.is_dir():
        return []
    return sorted(p for p in d.iterdir() if p.is_file() and p.suffix.lower() in EXTS)


def main() -> int:
    ap = argparse.ArgumentParser(description="图搜缓存 → product-images/<P>/tb（零浏览器）")
    ap.add_argument("base", help="工作目录（含 image-hunt-cfg.json / product-images）")
    ap.add_argument("--names", default="", help="只处理这些款，逗号分隔；默认全部")
    ap.add_argument("--dry-run", action="store_true", help="只报告命中情况，不复制文件")
    args = ap.parse_args()

    base = Path(args.base).resolve()
    cfg_path = base / "image-hunt-cfg.json"
    if not cfg_path.exists():
        sys.exit(f"找不到 {cfg_path}（先跑 table-to-config.py 生成）")
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    workers = list(cfg.get("workers") or [])
    # 补全：分块后拆出来的 SPU（不在 image-hunt-cfg 里）用 relist-cfg 的 osn 当 cacheKey
    relist_path = base / "relist-cfg.json"
    if relist_path.exists():
        try:
            have = {w.get("name") for w in workers}
            for rw in (json.loads(relist_path.read_text(encoding="utf-8")).get("workers") or []):
                if rw.get("name") not in have:
                    workers.append({"name": rw.get("name"), "cacheKey": str(rw.get("osn") or "").lower()})
        except Exception:
            pass
    only = {x.strip() for x in args.names.split(",") if x.strip()}
    root = cache_root()

    result_path = base / "image-hunt-result.json"
    result = {}
    if result_path.exists():
        try:
            result = json.loads(result_path.read_text(encoding="utf-8"))
        except Exception:
            result = {}

    rows, hit_n, miss_n = [], 0, 0
    for w in workers:
        name = w.get("name", "")
        if only and name not in only:
            continue
        key = str(w.get("cacheKey") or "").strip().lower()
        cdir = root / key
        media = cdir / "media"
        counts = {sub: len(list_jpg(media / sub)) for sub in ("main", "sku", "detail")}
        if not key or sum(counts.values()) == 0:
            miss_n += 1
            rows.append((name, key, "-", "MISS", "缓存无素材 → 走以图搜图"))
            continue
        hit_n += 1
        meta = {}
        try:
            meta = json.loads((cdir / "meta.json").read_text(encoding="utf-8"))
        except Exception:
            pass
        dst = base / "product-images" / name / "tb"
        if not args.dry_run:
            for sub in ("main", "sku", "detail"):
                sd = dst / sub
                sd.mkdir(parents=True, exist_ok=True)
                for old in sd.glob("*"):
                    if old.is_file():
                        old.unlink()
                for f in list_jpg(media / sub):
                    shutil.copyfile(f, sd / f.name)
            result[name] = {
                "chosen": meta.get("url") or (result.get(name) or {}).get("chosen") or "",
                "title": meta.get("title") or (result.get(name) or {}).get("title") or "",
                "autoMatched": True,
                "cacheHit": True,
                "cacheKey": key,
                "mainCount": counts["main"],
                "skuCount": counts["sku"],
                "detailCount": counts["detail"],
                "notes": "本地图搜缓存复用（零淘宝访问）",
            }
        rows.append((name, key, f"{counts['main']}/{counts['sku']}/{counts['detail']}", "HIT", (meta.get("title") or "")[:44]))

    for name, key, cnt, st, msg in rows:
        print(f"  {name:<4} key={key:<8} main/sku/detail={cnt:<10} {st:<4} {msg}")

    if not args.dry_run and hit_n:
        result_path.write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"已写 {result_path}（cacheHit {hit_n} 款）")
    print(f"完成：命中 {hit_n} 款、缺失 {miss_n} 款（缓存目录 {root}）")
    if hit_n and not args.dry_run:
        print("下一步：重跑 table-to-config.py 自动把 tb 图带进 displayFiles/detailFiles；"
              "详情剔除可写 work/detail-exclude.json（1 起始序号）。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
