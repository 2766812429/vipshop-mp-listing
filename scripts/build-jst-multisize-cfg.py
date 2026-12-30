#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Reusable builder for Vipshop home-slipper multisize-cfg.json from Jushuitan data.

Handles all common pitfalls automatically:
  - Title sanitization (strips 防滑/速干/批发/控价文案, truncates <=28 chars)
  - Standard 2-char color alias collision avoidance (e.g. 咖色 -> 咖色款)
  - Verified home-slipper size button IDs (10986..9340)
  - Automatic Cartesian padding (inv=0 placeholders for missing color x size cells)
  - Auto-reads actual prepared/sku/*.jpg filenames in sorted order
  - Supports --split N to shard into cfg-a.json, cfg-b.json, ... for parallel subagents
"""
from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

GOOD_BTNS = ["10986", "10987", "9336", "9337", "9338", "9339", "9340"]
STD_COLOR_RENAME = {
    "咖色": "咖色款", "紫色": "紫色款", "粉色": "粉色款", "米色": "米色款",
    "藏青": "藏青款", "黑色": "黑色款", "白色": "白色款", "灰色": "灰色款",
    "蓝色": "蓝色款", "绿色": "绿色款", "黄色": "黄色款", "红色": "红色款",
}
BAD_TITLE_WORDS = [
    "防滑", "速干", "批发", "跨境", "外贸", "一件代发", "代发", "现货", "工厂直销",
    "【亲！新品控价-破价不发货】", "亲！", "新品控价", "破价不发货",
]


def clean_alias(s: str) -> str:
    s = re.sub(r"\s+", "", s or "")
    return STD_COLOR_RENAME.get(s, s)


def make_title(raw: str, pid: str) -> str:
    t = raw or ""
    for bad in BAD_TITLE_WORDS:
        t = t.replace(bad, "")
    t = re.sub(r"[\s\[\]【】()（）]+", "", t)
    # 过短时按结构补齐常用搜索词（目标 22-30 字）
    for kw in ["秋冬", "男女童", "室内", "家居", "保暖", "加绒", "棉拖鞋"]:
        if len(t) >= 22:
            break
        if kw not in t:
            t += kw
    # 超过 28 字时优先收口在完整词尾，避免截断成「...中大童毛」
    if len(t) > 28:
        t = t[:28]
        if t.endswith(("毛", "拖", "鞋", "加", "保", "中", "大")):
            for end in ("毛毛拖鞋", "棉拖鞋", "家居鞋", "拖鞋", "棉拖", "棉鞋"):
                if end in raw and not t.endswith(end) and len(t) >= 24:
                    t = t[:-len(end)] + end
                    break
    return t[:30] or f"儿童棉拖鞋冬季男女童卡通家居室内保暖毛毛拖鞋{pid}"


def main() -> int:
    ap = argparse.ArgumentParser(description="Build multisize-cfg.json (or split cfg-a/b.json) for Vipshop home-slipper")
    ap.add_argument("--jst", required=True, help="Path to jst.json")
    ap.add_argument("--skus", required=True, help="Path to jst-skus.json")
    ap.add_argument("--img-root", required=True, help="Path to product-images dir")
    ap.add_argument("--out-dir", required=True, help="Output directory for cfg JSON(s)")
    ap.add_argument("--store", required=True, help="Target Vipshop store name")
    ap.add_argument("--brand", required=True, help="Brand name")
    ap.add_argument("--prefix", required=True, help="SKU code prefix (e.g. 猪爸爸)")
    ap.add_argument("--org", required=True, help="Factory org name")
    ap.add_argument("--addr", required=True, help="Factory address")
    ap.add_argument("--std", required=True, help="Execution standard (e.g. QB/T 2977-2008)")
    ap.add_argument("--split", type=int, default=1, help="Number of parallel shards (default 1)")
    ap.add_argument("--space-prefix", default="vip-run", help="TaskSpace prefix for sharded configs")
    args = ap.parse_args()

    jst = json.loads(Path(args.jst).read_text(encoding="utf-8"))
    jst_skus = json.loads(Path(args.skus).read_text(encoding="utf-8"))
    img_root = Path(args.img_root)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    workers = []
    for d in jst:
        pid = d["id"]
        osn = d["osn"]
        vps = d["vps"]
        color_objs = d["colorImgs"]
        raw_skus = jst_skus.get(pid, [])

        sku_dir = img_root / pid / "prepared" / "sku"
        actual_sku_files = sorted(p.name for p in sku_dir.glob("*.jpg"))
        if not actual_sku_files:
            raise SystemExit(f"No prepared SKU images found in {sku_dir}")

        colors = []
        for i, c in enumerate(color_objs):
            alias = clean_alias(c["name"])
            sf = actual_sku_files[i] if i < len(actual_sku_files) else actual_sku_files[0]
            colors.append({"alias": alias, "skuFile": sf})

        size_order = []
        for s in raw_skus:
            if s["size"] not in size_order:
                size_order.append(s["size"])

        sizes = [{"btn": GOOD_BTNS[i % len(GOOD_BTNS)], "alias": re.sub(r"\s+", "", sz)} for i, sz in enumerate(size_order)]
        sku_lookup = {(clean_alias(s["color"]), re.sub(r"\s+", "", s["size"])): s for s in raw_skus}

        skus = []
        miss = 0
        for c in colors:
            for z in sizes:
                s = sku_lookup.get((c["alias"], z["alias"]))
                if s:
                    skus.append({
                        "colorAlias": c["alias"],
                        "sizeAlias": z["alias"],
                        "code": f"{args.prefix}-{s['skuCode']}",
                        "vps": str(vps),
                        "mps": f"{float(vps) * 2:.1f}",
                        "inv": "100",
                    })
                else:
                    miss += 1
                    skus.append({
                        "colorAlias": c["alias"],
                        "sizeAlias": z["alias"],
                        "code": f"{args.prefix}-{osn}-缺货占位{miss}",
                        "vps": str(vps),
                        "mps": f"{float(vps) * 2:.1f}",
                        "inv": "0",
                    })

        raw_title = d.get("title", "")
        title = make_title(raw_title, pid)
        is_full_heel = ("包跟" in title) or ("棉鞋" in raw_title)
        checks = [
            ["118", "30152"],
            ["73", "453"],
            ["73", "454"],
            ["47", "20477"],
            ["2266", "31611"],
            ["2266", "31612"],
            ["975", "32739"],
            ["595", "12613"],
        ]
        customs = {}
        if "TPR" in raw_title or any("TPR" in c["name"] for c in color_objs):
            checks.append(["1642", "45449"])
        else:
            checks.append(["1642", "18739"])
            customs["multiAttr_1642_18739"] = "其他鞋底材质"

        workers.append({
            "name": pid,
            "cat": ["日用家居", "个人居家用品", "家居拖鞋"],
            "brand": args.brand,
            "title": title,
            "osn": osn,
            "area": "中国大陆",
            "colorBtn": "3119",
            "stripColorSpace": True,
            "colors": colors,
            "sizes": sizes,
            "skus": skus,
            "attr": {
                "checks": checks,
                "selectsClass": {
                    "required-class-38": "全包跟拖鞋" if is_full_heel else "半包根拖鞋",
                    "required-class-3119": "否",
                },
                "customs": customs,
                "texts": {
                    "生产/经销/进口厂家": args.org,
                    "厂家地址": args.addr,
                    "执行标准-旧": args.std,
                },
            },
        })
        print(f"[{pid}] osn={osn} colors={len(colors)} sizes={len(sizes)} skus={len(skus)} padded={miss}")

    n = max(1, args.split)
    if n == 1:
        work_dir = out_dir / "work"
        work_dir.mkdir(parents=True, exist_ok=True)
        cfg = {
            "space": args.space_prefix,
            "page": "p2",
            "store": args.store,
            "imgRoot": str(img_root).replace("\\", "/"),
            "workDir": str(work_dir).replace("\\", "/"),
            "save": True,
            "stopOnError": False,
            "workers": workers,
        }
        p = out_dir / "multisize-cfg.json"
        p.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"Wrote {p}")
    else:
        chunk = (len(workers) + n - 1) // n
        for i in range(n):
            ws = workers[i * chunk : (i + 1) * chunk]
            if not ws:
                continue
            tag = chr(ord("a") + i)
            work_dir = out_dir / f"work-{tag}"
            work_dir.mkdir(parents=True, exist_ok=True)
            cfg = {
                "space": f"{args.space_prefix}-{tag}",
                "page": "p2",
                "store": args.store,
                "imgRoot": str(img_root).replace("\\", "/"),
                "workDir": str(work_dir).replace("\\", "/"),
                "save": True,
                "stopOnError": False,
                "workers": ws,
            }
            p = out_dir / f"cfg-{tag}.json"
            p.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
            print(f"Wrote {p} ({len(ws)} workers)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
