#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""唯品会上架图片预处理工具（vipshop-mp-listing 技能配套）。

解决的问题：
  * 外网图是 WebP / PNG，唯品会要求 jpg/jpeg
  * 展示图 / SKU 图必须 1:1，尺寸 800~2500，>2400 会自动缩到 2400
  * 详情图宽必须 >= 640（唯品会详情图常见 628px 宽，上传会被拒）
  * 详情图高必须 <= 3x 宽（长图要切分）
  * 单张 <= 3MB（2026-12-23 用户确认上传上限已放宽到 3M，无需再压到 1MB）

用法（PowerShell，Python 3 + Pillow）：
  py -3 vip-image-prep.py "G:/.../product-images/P1-梳子"
  py -3 vip-image-prep.py "G:/.../product-images"            # 批量：处理所有含 main/sku/detail 的子目录
  py -3 vip-image-prep.py "G:/.../P1-梳子" --out "G:/.../P1-prepared"

输出（不覆盖原图）：
  <商品目录>/prepared/main/*.jpg    1:1 展示图（800~2400）
  <商品目录>/prepared/sku/*.jpg     1:1 颜色图（800~2400）
  <商品目录>/prepared/detail/*.jpg  详情图（宽 >= 640，高 <= 3x 宽）
  <商品目录>/prepared/report.json   每张图的处理前后尺寸/体积

本工具有意不处理的：图片内容本身（选哪个颜色、哪张做主图）仍需人看。
"""

from __future__ import annotations

import argparse
import io
import json
import math
import sys
from pathlib import Path

try:
    from PIL import Image, ImageFilter, ImageOps
except ImportError:  # pragma: no cover
    sys.exit("需要 Pillow：py -3 -m pip install pillow")

MAX_BYTES = 2950 * 1024          # 单张 <= 2.95MB（2026-12-23 起上传上限 3M，留 100KB 安全余量）
SQ_MIN = 800                     # 展示图最短边
SQ_MAX = 2400                    # >2400 自动缩到 2400（保留高清，平台会自动缩到 1200 展示）
DETAIL_MIN_W = 640               # 详情图最小宽
DETAIL_TARGET_W = 800            # 详情图宽度不足时放大到的目标宽（留出余量）
DETAIL_MAX_W = 1600              # 详情图超过此宽自动缩小（避免 4096 超大图）
DETAIL_MAX_RATIO = 3             # 高 <= 3 x 宽
IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif", ".tif", ".tiff"}


def to_rgb(im: Image.Image) -> Image.Image:
    """转 RGB；带透明通道的用白底合成（唯品会不接受透明 JPG 语义）。"""
    if im.mode == "RGB":
        return im
    if im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info):
        rgba = im.convert("RGBA")
        bg = Image.new("RGB", rgba.size, (255, 255, 255))
        bg.paste(rgba, mask=rgba.split()[-1])
        return bg
    return im.convert("RGB")


def is_jpeg(path: Path) -> bool:
    with open(path, "rb") as fh:
        head = fh.read(3)
    return head == b"\xff\xd8\xff"


def save_jpeg(im: Image.Image, dest: Path, quality: int = 94, min_w: int = 640) -> tuple[int, int]:
    """存 JPEG，超过 MAX_BYTES 自动降质量；仍超限则按比例缩分辨率（不低于 min_w）直到达标。返回 (字节数, 最终质量)。"""
    dest.parent.mkdir(parents=True, exist_ok=True)
    cur = im
    q = quality
    while True:
        buf = io.BytesIO()
        cur.save(buf, "JPEG", quality=q, optimize=True)
        data = buf.getvalue()
        if len(data) <= MAX_BYTES:
            break
        if q > 55:
            q -= 8
            continue
        w, h = cur.size
        if w > min_w:
            nw = max(min_w, round(w * 0.85))
            nh = max(1, round(h * (nw / w)))
            if nw < w:
                cur = cur.resize((nw, nh), Image.LANCZOS)
                q = 82
                continue
        if q > 35:
            q -= 5
            continue
        break
    dest.write_bytes(data)
    return len(data), q


def make_square(im: Image.Image) -> Image.Image:
    """把非 1:1 图补成 1:1：模糊背景铺满 + 前景居中留白（与 vip-helpers.makeSquareDataUrl 同款）。"""
    w, h = im.size
    if w == h:
        return im
    side = max(w, h)
    # 背景：按 cover 放大后居中裁成正方形，再模糊
    cover = max(side / w, side / h)
    bw, bh = round(w * cover), round(h * cover)
    bg = im.resize((bw, bh), Image.LANCZOS)
    left, top = (bw - side) // 2, (bh - side) // 2
    bg = bg.crop((left, top, left + side, top + side)).filter(
        ImageFilter.GaussianBlur(max(8, side // 40))
    )
    # 前景：按 contain 缩放后居中
    fit = min(side / w, side / h)
    fw, fh = max(1, round(w * fit)), max(1, round(h * fit))
    fg = im.resize((fw, fh), Image.LANCZOS)
    canvas = bg.copy()
    canvas.paste(fg, ((side - fw) // 2, (side - fh) // 2))
    return canvas


def fit_square_size(im: Image.Image) -> Image.Image:
    w, h = im.size
    if w != h:
        im = make_square(im)
        w = h = im.size[0]
    if max(w, h) > SQ_MAX:
        im = im.resize((SQ_MAX, SQ_MAX), Image.LANCZOS)
    elif min(w, h) < SQ_MIN:
        im = im.resize((SQ_MIN, SQ_MIN), Image.LANCZOS)
    return im


def prepare_detail(im: Image.Image, target_w: int = DETAIL_TARGET_W) -> list[Image.Image]:
    """详情图：宽不足 640 时放大到 target_w；超过 1200 时缩小到 1200；高超过 3x 宽时纵向切分。"""
    w, h = im.size
    if w < DETAIL_MIN_W:
        scale = max(target_w / w, DETAIL_MIN_W / w)
        im = im.resize((round(w * scale), round(h * scale)), Image.LANCZOS)
        w, h = im.size
    elif w > DETAIL_MAX_W:
        scale = DETAIL_MAX_W / w
        im = im.resize((DETAIL_MAX_W, max(1, round(h * scale))), Image.LANCZOS)
        w, h = im.size
    if h <= DETAIL_MAX_RATIO * w:
        return [im]
    n = math.ceil(h / (DETAIL_MAX_RATIO * w))
    step = math.ceil(h / n)
    parts = []
    for i in range(n):
        top = i * step
        bottom = min(h, top + step)
        if bottom - top >= 1:
            parts.append(im.crop((0, top, w, bottom)))
    return parts


def describe(p: Path) -> dict:
    with Image.open(p) as im:
        return {"w": im.size[0], "h": im.size[1], "mode": im.mode, "format": im.format or ""}


def process_square_file(src: Path, dest_dir: Path) -> list[dict]:
    """展示图 / SKU 图 / 方图：1:1、800~1200、JPEG。"""
    meta = describe(src)
    dest = dest_dir / (src.stem + ".jpg")
    # 已经合规的 JPEG 直接原样复制（避免二次压缩）
    if (
        is_jpeg(src)
        and meta["w"] == meta["h"]
        and SQ_MIN <= meta["w"] <= 2500
        and src.stat().st_size <= MAX_BYTES
    ):
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(src.read_bytes())
        return [{
            "src": src.name, "out": dest.name, "action": "copy",
            "before": meta, "after": {"w": meta["w"], "h": meta["h"], "bytes": dest.stat().st_size},
        }]
    with Image.open(src) as im:
        im = ImageOps.exif_transpose(im)
        im = to_rgb(im)
        im = fit_square_size(im)
        nbytes, q = save_jpeg(im, dest, min_w=SQ_MIN)
    return [{
        "src": src.name, "out": dest.name, "action": "square+convert",
        "before": meta, "after": {"w": im.size[0], "h": im.size[1], "bytes": nbytes, "quality": q},
    }]


def process_detail_file(src: Path, dest_dir: Path, target_w: int) -> list[dict]:
    """详情图：宽 >= 640、高 <= 3x 宽、JPEG。过长则切成多张。"""
    meta = describe(src)
    if (
        is_jpeg(src)
        and DETAIL_MIN_W <= meta["w"] <= DETAIL_MAX_W
        and meta["h"] <= DETAIL_MAX_RATIO * meta["w"]
        and src.stat().st_size <= MAX_BYTES
    ):
        dest = dest_dir / (src.stem + ".jpg")
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(src.read_bytes())
        return [{
            "src": src.name, "out": dest.name, "action": "copy",
            "before": meta, "after": {"w": meta["w"], "h": meta["h"], "bytes": dest.stat().st_size},
        }]
    with Image.open(src) as im:
        im = ImageOps.exif_transpose(im)
        im = to_rgb(im)
        parts = prepare_detail(im, target_w)
    out = []
    for i, part in enumerate(parts):
        name = (src.stem + (f"-{i + 1:02d}" if len(parts) > 1 else "")) + ".jpg"
        dest = dest_dir / name
        nbytes, q = save_jpeg(part, dest, min_w=DETAIL_MIN_W)
        out.append({
            "src": src.name, "out": dest.name,
            "action": "detail" + ("+split" if len(parts) > 1 else "") + "+convert",
            "before": meta,
            "after": {"w": part.size[0], "h": part.size[1], "bytes": nbytes, "quality": q},
        })
    return out


def process_product(prod_dir: Path, out_dir: Path, target_w: int) -> dict:
    report = {"product": prod_dir.name, "out": str(out_dir), "files": [], "warnings": []}
    any_file = False
    for sub in ("main", "sku", "square"):
        src_dir = prod_dir / sub
        if not src_dir.is_dir():
            continue
        for f in sorted(src_dir.iterdir()):
            if f.suffix.lower() not in IMAGE_EXT:
                continue
            any_file = True
            report["files"].extend({**record,"directory":sub} for record in process_square_file(f, out_dir / sub))
    det_dir = prod_dir / "detail"
    if det_dir.is_dir():
        for f in sorted(det_dir.iterdir()):
            if f.suffix.lower() not in IMAGE_EXT:
                continue
            any_file = True
            report["files"].extend({**record,"directory":"detail"} for record in process_detail_file(f, out_dir / "detail", target_w))
    if not any_file:
        report["warnings"].append("未找到 main/sku/square/detail 图片")
    return report


def find_products(root: Path) -> list[Path]:
    """root 自身若是商品目录（有 main/sku/detail）就只处理它；否则找子目录。"""
    subs = {"main", "sku", "square", "detail"}
    if any((root / s).is_dir() for s in subs):
        return [root]
    return [d for d in sorted(root.iterdir()) if d.is_dir() and any((d / s).is_dir() for s in subs)]


def prepare_cached(product, out, width, cache):
    import hashlib
    import shutil
    import tempfile
    from PIL import __version__ as pillow_version

    def digest(file):
        with file.open('rb') as stream:
            return hashlib.file_digest(stream,'sha256').hexdigest()

    inputs = [(file.relative_to(product).as_posix(), digest(file))
              for sub in ('main','sku','square','detail')
              for file in sorted((product/sub).glob('*')) if file.is_file() and file.suffix.lower() in IMAGE_EXT]
    if not cache or not inputs:
        return process_product(product,out,width)
    signature = hashlib.sha256(json.dumps([digest(Path(__file__)),pillow_version,width,inputs]).encode()).hexdigest()
    entry = cache/'prepared'/signature
    def restore():
        manifest = json.loads((entry/'cache.json').read_text(encoding='utf8'))
        for relative, expected in manifest['assets'].items():
            if digest(entry/relative) != expected:
                raise ValueError('缓存图片内容已变化')
        for relative in manifest['assets']:
            target = out/relative
            if target.exists() and digest(target) == manifest['assets'][relative]:
                continue
            target.parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(entry/relative,target)
        return {**manifest['report'],'product':product.name,'out':str(out),'cache':'hit'}
    try:
        return restore()
    except (OSError,ValueError,KeyError):
        pass
    report = process_product(product,out,width)
    assets = {relative:digest(out/relative) for relative in
              {f"{record['directory']}/{record['out']}" for record in report['files']}}
    if not entry.exists():
        entry.parent.mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(dir=entry.parent) as temporary:
            stage=Path(temporary)/'entry'
            for relative in assets:
                target=stage/relative
                target.parent.mkdir(parents=True,exist_ok=True)
                shutil.copyfile(out/relative,target)
            stage.mkdir(exist_ok=True)
            (stage/'cache.json').write_text(json.dumps({'assets':assets,'report':report},ensure_ascii=False),encoding='utf8')
            try:
                stage.rename(entry)
            except OSError:
                if not entry.exists():
                    raise
    return {**report,'cache':'miss'}


def main() -> int:
    ap = argparse.ArgumentParser(description="唯品会上架图片预处理")
    ap.add_argument("path", help="商品图片目录，或包含多个商品目录的根目录")
    ap.add_argument("--out", help="输出目录（默认 <商品目录>/prepared）")
    ap.add_argument("--detail-width", type=int, default=DETAIL_TARGET_W,
                    help=f"详情图宽度不足时的目标宽（默认 {DETAIL_TARGET_W}）")
    ap.add_argument("--cache-dir", type=Path)
    ap.add_argument("--timing-dir", type=Path)
    args = ap.parse_args()

    root = Path(args.path)
    if not root.exists():
        sys.exit(f"路径不存在：{root}")
    products = find_products(root)
    if not products:
        sys.exit(f"没有找到含 main/sku/detail 的商品目录：{root}")

    all_reports = []
    for prod in products:
        out_dir = Path(args.out) if args.out else prod / "prepared"
        from listing_timing import timed
        with timed(args.timing_dir, "image-prep", prod.name):
            rep = prepare_cached(prod, out_dir, args.detail_width, args.cache_dir)
        out_dir.mkdir(parents=True, exist_ok=True)
        all_reports.append(rep)
        print(f"\n== {prod.name} -> {out_dir}")
        for f in rep["files"]:
            b, a = f["before"], f["after"]
            flag = "" if f["action"] == "copy" else "  [处理]"
            print(f"  {f['src']:<22} {b['w']}x{b['h']} {b.get('format', '')} -> {a['w']}x{a['h']} "
                  f"{a['bytes'] // 1024}K{f'  q={a.get('quality')}' if a.get('quality') else ''}{flag}")
        for w in rep["warnings"]:
            print("  !", w)
        (out_dir / "report.json").write_text(
            json.dumps(rep, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"\n完成：{len(all_reports)} 个商品，报告已写入各自 prepared/report.json")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
