#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""图搜素材拼图确认（只拼 main / sku，不拼详情图）。

2026-12-21 提速约定：
  - 主图（tb/main）和 SKU 图（tb/sku）各拼一张带序号的 contact sheet，用来快速目视确认同款；
  - 详情图（tb/detail）不做拼图，按顺序取过滤后的前 N 张（worker-image-hunt 已默认只下前 18 张）。

用法：
  py -3 hunt-sheets.py "<BASE>" [--names P01,P02] [--out <BASE>/work] [--cell 240]

输出：<out>/sheet-<name>-main.jpg、<out>/sheet-<name>-sku.jpg（无图的类别跳过）
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

try:
    from PIL import Image, ImageDraw, ImageFont
except ImportError:  # pragma: no cover
    sys.exit("需要 Pillow：py -3 -m pip install pillow")

EXTS = (".jpg", ".jpeg", ".png", ".webp")


def load_font(size: int):
    for name in ("msyh.ttc", "simhei.ttf", "arial.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except Exception:
            continue
    return ImageFont.load_default()


def make_sheet(files: list[Path], out_path: Path, cell: int = 240, cols: int = 5) -> bool:
    files = [f for f in files if f.suffix.lower() in EXTS]
    if not files:
        return False
    label_h = 22
    rows = (len(files) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * cell, rows * (cell + label_h)), (255, 255, 255))
    draw = ImageDraw.Draw(sheet)
    font = load_font(15)
    for i, f in enumerate(files):
        try:
            im = Image.open(f).convert("RGB")
        except Exception:
            continue
        im.thumbnail((cell - 6, cell - 6), Image.LANCZOS)
        r, c = divmod(i, cols)
        x = c * cell + (cell - im.width) // 2
        y = r * (cell + label_h) + (cell - im.height) // 2
        sheet.paste(im, (x, y))
        draw.rectangle([c * cell, r * (cell + label_h) + cell, (c + 1) * cell - 1, (r + 1) * (cell + label_h) - 1], outline=(230, 230, 230))
        draw.text((c * cell + 6, r * (cell + label_h) + cell + 3), f"{i + 1}. {f.stem}", fill=(20, 20, 20), font=font)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_path, "JPEG", quality=88)
    return True


def main() -> int:
    ap = argparse.ArgumentParser(description="图搜素材拼图（仅 main/sku）")
    ap.add_argument("base", help="工作目录（含 product-images/）")
    ap.add_argument("--names", default="", help="只处理这些商品名，逗号分隔；默认全部")
    ap.add_argument("--out", default="", help="输出目录，默认 <base>/work")
    ap.add_argument("--cell", type=int, default=240)
    ap.add_argument("--cols", type=int, default=5)
    args = ap.parse_args()

    base = Path(args.base)
    img_root = base / "product-images"
    out_dir = Path(args.out) if args.out else base / "work"
    if not img_root.is_dir():
        sys.exit(f"找不到 {img_root}")
    names = [x.strip() for x in args.names.split(",") if x.strip()] if args.names else sorted(
        d.name for d in img_root.iterdir() if d.is_dir() and (d / "tb").is_dir()
    )
    done = 0
    for name in names:
        tb = img_root / name / "tb"
        if not tb.is_dir():
            print(f"跳过 {name}：没有 tb/ 素材（先跑 worker-image-hunt collect）")
            continue
        for sub in ("main", "sku"):
            files = sorted(f for f in (tb / sub).iterdir() if f.is_file() and f.suffix.lower() in EXTS) if (tb / sub).is_dir() else []
            out = out_dir / f"sheet-{name}-{sub}.jpg"
            if make_sheet(files, out, args.cell, args.cols):
                print(f"拼图 {name} {sub}: {len(files)} 张 -> {out}")
                done += 1
            else:
                print(f"无图 {name} {sub}")
    print(f"完成：{done} 张拼图（详情图不做拼图，按顺序取过滤后的前 N 张）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
