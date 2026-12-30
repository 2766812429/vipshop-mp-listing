#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从供应商图包（主图/属性图/详情图）一键生成多色多码图集与 worker-multisize 分片配置。

解决的痛点（2026-12-28 玉元坊复盘）：
  - 原流程只把 2 张通用图放进 prepared/main，导致每色商品展示图只有 3 张；
    本脚本把每色专属展示图（图包「属性图」前 N 张，默认 12 张顶格）处理进 prepared/main-by-color/<干净别名>/，
    并在配置 colors[].mainDir 中显式指定，worker-multisize 会直接使用。
  - 自动清洗尺码展示别名（去「（含标）」等备注和「【适合…】」供货说明）与商家编码（仅 2 个 `-`、无空格）。
  - 每张图调用同目录 vip-image-prep.py 的标准方图/详情规则（1:1、800~2400、≤2.95MB）。
  - 每个分片写入独立 space 名与独立 workDir（避免并行子代理互相覆盖 multisize-results.json），
    另输出 all-workers.json（含 rows）供 export-sku-cost.py 直接 --cfg 使用。

用法示例：
  py -3 build-color-galleries.py \
    --pkg "G:/.../玉元坊图包-5884075" \
    --xlsx "G:/.../优奇玉元坊上架.xlsx" \
    --groups-json "G:/.../groups.json" \
    --out "G:/.../build-out" \
    --fabric "全棉" --store "优奇玩具专营店" --split 3 --space-prefix vip-yyf1230

groups.json 格式：
  [
    {"name": "G01", "title": "22~30字差异化标题", "osn": "玉元坊-全棉新批1", "sub": "全棉床品",
     "colors": ["巴库库洛米-基础款", "宝宝凯蒂猫-基础款", "...最多6个"]},
    ...
  ]
若省略 --groups-json，则按图包「主图」文件自动每 --max-colors（默认 6）色切一组，
款号用 --osn-prefix 加序号，标题按 --title-prefix 加序号（建议正式上架用 --groups-json 自定义 22~30 字差异化标题）。
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import math
import re
import shutil
import sys
from pathlib import Path

import openpyxl

SCRIPT_DIR = Path(__file__).resolve().parent
TPL_FILE = SCRIPT_DIR.parent / "references" / "category-templates" / "infant-bedding.json"


def load_prep_module():
    spec = importlib.util.spec_from_file_location("vip_image_prep", SCRIPT_DIR / "vip-image-prep.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


prep = load_prep_module()


def norm_hdr(v) -> str:
    return re.sub(r"[\s\n\r]+", "", str(v or ""))


def find_best_col(headers, rows_vals, exact_names):
    """优先精确表头；同名重复列（如两个「唯品价」）选非空数值最多的列。"""
    cand = []
    for name in exact_names:
        idxs = [i for i, h in enumerate(headers) if h == name]
        if idxs:
            cand = idxs
            break
    if not cand:
        for i, h in enumerate(headers):
            if h and any(n in h for n in exact_names):
                cand.append(i)
    if not cand:
        return None
    def score(c):
        vals = [row[c] for row in rows_vals if c < len(row) and row[c] not in (None, "")]
        num_cnt = sum(1 for v in vals if isinstance(v, (int, float)) or str(v).replace(".", "", 1).isdigit())
        return (len(vals), num_cnt)
    return max(cand, key=score)


def read_table_rows(xlsx: Path):
    wb = openpyxl.load_workbook(xlsx, data_only=True)
    ws = wb.worksheets[0]
    max_col = ws.max_column
    header_row, headers = None, None
    for r in range(1, min(ws.max_row, 15) + 1):
        hs = [norm_hdr(ws.cell(r, c).value) for c in range(1, max_col + 1)]
        if "品牌" in hs and ("尺码" in hs or "规格名称" in hs):
            header_row, headers = r, hs
            break
    if header_row is None:
        raise SystemExit("未找到含「品牌」「尺码」的表头行")
    all_rows = [[ws.cell(r, c).value for c in range(1, max_col + 1)] for r in range(header_row + 1, ws.max_row + 1)]
    col_brand = find_best_col(headers, all_rows, ["品牌"])
    col_size = find_best_col(headers, all_rows, ["尺码", "规格名称"])
    col_vps = find_best_col(headers, all_rows, ["唯品价"])
    col_code = find_best_col(headers, all_rows, ["商家编码"])
    if col_size is None or col_vps is None:
        raise SystemExit("未找到「尺码」或「唯品价」列")

    data = []
    for offset, row in enumerate(all_rows):
        r = header_row + 1 + offset
        sv = row[col_size] if col_size < len(row) else None
        vv = row[col_vps] if col_vps < len(row) else None
        if sv not in (None, "") and vv not in (None, ""):
            data.append({"row": r, "raw_size": str(sv).strip(), "vps": float(str(vv).strip()), "code_cell": row[col_code] if col_code is not None else None})
    wb.close()
    if not data:
        raise SystemExit("表中没有同时含「尺码」和「唯品价」的有效行")
    # 取第一段连续行块（行号连续）
    first_block = [data[0]]
    for item in data[1:]:
        if item["row"] == first_block[-1]["row"] + 1:
            first_block.append(item)
        else:
            break
    return headers, header_row, first_block, col_brand


def clean_size_alias(raw: str) -> str:
    s = str(raw).strip()
    # 去掉「【适合套...】」「【含标】」等供货/包装备注，保留【床单款】这类前端有意义的规格前缀
    s = re.sub(r"【[^】]*(?:适合|含标|防伪|被芯|包装|备注)[^】]*】", "", s)
    s = re.sub(r"（[^）]*(?:含标|防伪|包装|备注)[^）]*）", "", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def size_for_code(alias: str) -> str:
    # 编码尺码段：去掉所有括号备注、横杠和空格，保证整条编码只有 2 个横杠
    s = re.sub(r"【[^】]*】", "", alias)
    s = re.sub(r"（[^）]*）|\([^)]*\)", "", s)
    return re.sub(r"[\s\-]+", "", s).strip()


def size_btn_for(alias: str, custom_map: dict | None = None) -> str:
    if custom_map:
        for pat, btn in custom_map.items():
            if re.search(pat, alias):
                return str(btn)
    if re.search(r"0[.\.]9\s*m", alias):
        return "11803"
    if re.search(r"1[.\.]2\s*m", alias):
        return "11805"
    if re.search(r"1[.\.]5\s*m", alias):
        return "11807"
    if re.search(r"1[.\.]8\s*m", alias):
        return "11808"
    return "9246"  # 单被套/均码兜底；别名仍写完整尺码文本


def nat_key(p: Path):
    return [int(t) if t.isdigit() else t for t in re.split(r"(\d+)", p.name)]


def find_color_files(attr_dir: Path, color: str) -> list[Path]:
    pat = re.compile(re.escape(color) + r"(\d+)\.jpg$", re.I)
    items = []
    for f in attr_dir.iterdir():
        m = pat.fullmatch(f.name)
        if m:
            items.append((int(m.group(1)), f))
    items.sort(key=lambda x: x[0])
    return [f for _, f in items]


def prep_square(src: Path, dest_dir: Path, new_name: str):
    tmp_dir = dest_dir / "_tmp"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    metas = prep.process_square_file(src, tmp_dir)
    produced = tmp_dir / (src.stem + ".jpg")
    dest_dir.mkdir(parents=True, exist_ok=True)
    target = dest_dir / new_name
    if target.exists():
        target.unlink()
    shutil.move(str(produced), str(target))
    shutil.rmtree(tmp_dir, ignore_errors=True)
    assert target.is_file() and target.stat().st_size <= 2950 * 1024, f"方图处理失败: {target}"
    return metas


def main() -> int:
    ap = argparse.ArgumentParser(description="从图包生成每色展示图/详情图与 worker-multisize 分片配置")
    ap.add_argument("--pkg", default="", help="供应商图包目录（内含 主图/属性图[/详情图]）")
    ap.add_argument("--main-dir", default="", help="主图目录（默认 <pkg>/主图）")
    ap.add_argument("--attr-dir", default="", help="每色属性图目录（默认 <pkg>/属性图）")
    ap.add_argument("--detail-dir", default="", help="共享详情图目录（默认 <pkg>/详情图 或 <pkg>/详情）")
    ap.add_argument("--detail-src-dir", default="", help="可选：已拆好的每色详情图父目录（其下子目录名为颜色名），复制到各组 prepared/detail-by-color/")
    ap.add_argument("--xlsx", required=True, help="原上架表（读品牌/尺码行/唯品价/成本行号）")
    ap.add_argument("--groups-json", default="", help="分组配置 JSON（可选，省略则自动每 --max-colors 色切组）")
    ap.add_argument("--max-colors", type=int, default=6, help="自动切组时每组最多颜色数（默认 6）")
    ap.add_argument("--max-main", type=int, default=12, help="每色展示图最多张数（默认 12，平台面板硬上限 12）")
    ap.add_argument("--title-prefix", default="卡通全棉儿童床上四件套床单床笠冬季保暖套件", help="自动切组标题前缀（21字，组数>1时末尾加 A/B/C 构成22字；也可直接 --titles-json 传差异化完整标题数组）")
    ap.add_argument("--titles-json", default="", help="可选 JSON 数组：每组完整标题列表（须 22~30 字、不含颜色/品牌/IP 词，自动按组数取用）")
    ap.add_argument("--osn-prefix", default="", help="自动切组款号前缀（默认取编码前缀+批次）")
    ap.add_argument("--code-prefix", default="", help="商家编码前缀（默认从原表商家编码第一个横杠前提取）")
    ap.add_argument("--fabric", default="牛奶绒", help="面料-其他自定义值（如 牛奶绒 / 全棉）")
    ap.add_argument("--cat", default="母婴用品/儿童居家出行/婴童床上用品", help="三级类目，斜杠分隔")
    ap.add_argument("--brand", default="", help="品牌名（默认取原表品牌列）")
    ap.add_argument("--attr-json", default="", help="自定义 attr JSON 文件路径（覆盖默认家纺属性）")
    ap.add_argument("--size-btn-map-json", default="", help="可选 JSON 对象：{尺码正则: 按钮id} 按序匹配覆盖默认按钮规则")
    ap.add_argument("--store", default="优奇玩具专营店", help="目标店铺名")
    ap.add_argument("--out", required=True, help="输出根目录（生成 images/、shard-N/cfg.json、all-workers.json）")
    ap.add_argument("--split", type=int, default=2, help="拆成几个并行分片（默认 2）")
    ap.add_argument("--space-prefix", default="vip-listing-ms", help="分片 TaskSpace 名称前缀（第 i 片为 <prefix>-i）")
    ap.add_argument("--main-extra-pkg", default="", help="可选额外通用展示图目录（补充进 prepared/main，不影响专属 mainDir）")
    args = ap.parse_args()

    pkg = Path(args.pkg).resolve() if args.pkg else None
    main_dir = Path(args.main_dir).resolve() if args.main_dir else (pkg / "主图" if pkg else None)
    attr_dir = Path(args.attr_dir).resolve() if args.attr_dir else (pkg / "属性图" if pkg else None)
    detail_dir = Path(args.detail_dir).resolve() if args.detail_dir else None
    if pkg:
        for cand in ("详情图", "详情"):
            if not detail_dir and (pkg / cand).is_dir():
                detail_dir = pkg / cand
    if not main_dir or not main_dir.is_dir() or not attr_dir or not attr_dir.is_dir():
        raise SystemExit("缺少主图目录或属性图目录（--pkg 下需有 主图/ 与 属性图/，或用 --main-dir/--attr-dir 指定）")
    max_main = max(1, min(12, int(args.max_main)))

    xlsx = Path(args.xlsx).resolve()
    headers, header_row, size_rows, col_brand = read_table_rows(xlsx)
    rows = [d["row"] for d in size_rows]
    brand = args.brand
    if not brand and col_brand is not None:
        wb = openpyxl.load_workbook(xlsx, data_only=True, read_only=True)
        ws = wb.worksheets[0]
        for r in rows:
            v = ws.cell(r, col_brand + 1).value
            if v:
                brand = str(v).strip()
                break
        wb.close()
    code_prefix = args.code_prefix
    if not code_prefix:
        cell_code = size_rows[0].get("code_cell")
        if cell_code and "-" in str(cell_code):
            code_prefix = str(cell_code).split("-")[0].strip()
    if not code_prefix:
        raise SystemExit("未能确定商家编码前缀，请显式传 --code-prefix")

    if args.groups_json:
        groups_spec = json.loads(Path(args.groups_json).read_text(encoding="utf-8"))
    else:
        all_colors = sorted([f.name[3:-4] for f in main_dir.iterdir() if f.name.startswith("主图_") and f.suffix.lower() == ".jpg"])
        groups_spec = []
        n_chunks = math.ceil(len(all_colors) / max(1, args.max_colors))
        letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
        titles_list = json.loads(Path(args.titles_json).read_text(encoding="utf-8")) if args.titles_json else []
        for gi in range(n_chunks):
            chunk = all_colors[gi * args.max_colors:(gi + 1) * args.max_colors]
            suffix = letters[gi] if n_chunks <= 26 else str(gi + 1)
            auto_title = (args.title_prefix[:28] + suffix)[:30] if n_chunks > 1 else args.title_prefix[:30]
            groups_spec.append({
                "name": f"G{gi+1:02d}",
                "title": str(titles_list[gi]) if gi < len(titles_list) else auto_title,
                "osn": f"{args.osn_prefix or code_prefix + '-床品'}-{gi+1}",
                "sub": "",
                "colors": chunk,
            })

    # 默认家纺属性（床品套装 + 四件套，与 12.25/12.28 玉元坊实测一致）
    tpl_d = json.loads(TPL_FILE.read_text(encoding="utf-8"))["defaults"] if TPL_FILE.is_file() else {}
    attr = {
        "checks": [[73, 454], [578, 20118], [578, 20193], [980, 19570]],
        "selectsClass": dict(tpl_d.get("selectsClass", {"required-class-153": "其他", "required-class-754": "其他", "required-class-2266": "男女通用"}), **{"required-class-3365": "四件套"}),
        "customs": dict(tpl_d.get("customs", {}), singleAttr_153_11903=args.fabric),
        "texts": dict(tpl_d.get("texts", {})),
    }
    if args.attr_json:
        custom_attr = json.loads(Path(args.attr_json).read_text(encoding="utf-8"))
        attr.update(custom_attr)
        attr["customs"] = dict(attr["customs"], **custom_attr.get("customs", {}))

    custom_size_map = json.loads(Path(args.size_btn_map_json).read_text(encoding="utf-8")) if args.size_btn_map_json else None
    sizes = [{"btn": size_btn_for(d["raw_size"], custom_size_map), "alias": clean_size_alias(d["raw_size"])} for d in size_rows]
    size_aliases = [z["alias"] for z in sizes]
    if len(set(size_aliases)) != len(size_aliases):
        raise SystemExit("清洗后的尺码别名出现重复，请人工调整: " + str(size_aliases))

    out_root = Path(args.out).resolve()
    img_root = out_root / "images"
    out_root.mkdir(parents=True, exist_ok=True)
    cat_list = args.cat.split("/")
    workers = []
    color_count_warn = []

    for gi, gs in enumerate(groups_spec):
        wname = str(gs["name"])
        osn = str(gs.get("osn") or f"{code_prefix}-{gi+1}")
        title = str(gs["title"])
        tlen = len(title)
        if not (22 <= tlen <= 30):
            color_count_warn.append(f"{wname} 标题长度 {tlen} 不在 22~30 字范围（{title}）")
        raw_colors = gs["colors"]
        clean_aliases = [re.sub(r"\s+", "", a).replace("-", "") for a in raw_colors]
        # 注意：前端颜色别名保留原横杠或去横杠？worker 只去空格，颜色别名横杠可保留（12.25 保留了横杠），仅编码颜色段去横杠。
        fe_aliases = [re.sub(r"\s+", "", a) for a in raw_colors]

        wdir = img_root / wname / "prepared"
        (wdir / "sku").mkdir(parents=True, exist_ok=True)
        (wdir / "main").mkdir(parents=True, exist_ok=True)
        (wdir / "detail").mkdir(parents=True, exist_ok=True)

        # main/ 放第一张色图作为兜底通用展示图（至少 1 张，目录非空更稳）；有额外通用图也放入
        color_objs, sku_tuples = [], []
        for ci, raw_c in enumerate(raw_colors):
            cfiles = find_color_files(attr_dir, raw_c)
            if not cfiles:
                raise SystemExit(f"颜色「{raw_c}」在属性图目录一张图都没有，无法生成展示图")
            if len(cfiles) < max_main:
                print(f"WARN: 颜色「{raw_c}」属性图仅 {len(cfiles)} 张（不足 {max_main} 张），按实际可用张数取全部 {len(cfiles)} 张")
            # 1) sku 色图：用属性图第 1 张（与主图一致）
            sku_name = f"color-{ci+1:02d}.jpg"
            prep_square(cfiles[0], wdir / "sku", sku_name)
            if ci == 0:
                shutil.copy2(wdir / "sku" / sku_name, wdir / "main" / "image-01.jpg")
            if args.main_extra_pkg and Path(args.main_extra_pkg).is_dir():
                for ex in sorted(Path(args.main_extra_pkg).iterdir(), key=nat_key)[:3]:
                    if ex.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp"):
                        prep_square(ex, wdir / "main", f"extra-{ci+1:02d}-{ex.stem}.jpg")
            # 2) 每色专属展示图：main-by-color/<前端干净别名>/d01..d12.jpg
            m_rel = f"main-by-color/{fe_aliases[ci]}"
            m_dest = wdir / m_rel
            m_dest.mkdir(parents=True, exist_ok=True)
            for k in range(min(max_main, len(cfiles))):
                prep_square(cfiles[k], m_dest, f"d{k+1:02d}.jpg")
            # 3) 每色专属详情图（可选：从 --detail-src-dir 复制并按 detailDir 引用）
            c_entry = {"alias": fe_aliases[ci], "skuFile": sku_name, "mainDir": m_rel}
            if args.detail_src_dir:
                src_d = Path(args.detail_src_dir) / raw_c
                if not src_d.is_dir():
                    raise SystemExit(f"--detail-src-dir 下找不到颜色目录: {src_d}")
                d_rel = f"detail-by-color/{fe_aliases[ci]}"
                d_dest = wdir / d_rel
                if d_dest.exists():
                    shutil.rmtree(d_dest)
                shutil.copytree(src_d, d_dest, ignore=shutil.ignore_patterns("*.json", "*.txt"))
                c_entry["detailDir"] = d_rel
            color_objs.append(c_entry)

            # 组装该色各尺码 SKU
            for si, sz in enumerate(sizes):
                dinfo = size_rows[si]
                vps = dinfo["vps"]
                code = f"{code_prefix}-{clean_aliases[ci]}-{size_for_code(sz['alias'])}"
                if code.count("-") != 2 or re.search(r"\s", code):
                    raise SystemExit(f"生成的商家编码不合规（须仅2个横杠且无空格）: {code}")
                sku_tuples.append({"colorAlias": fe_aliases[ci], "sizeAlias": sz["alias"], "code": code, "vps": f"{vps:g}", "mps": f"{round(vps*2, 2):g}", "inv": "100"})

        # worker-multisize 无条件读 prepared/detail 目录，填充共享详情（取第1色详情或详情图目录）
        shared_det_dst = wdir / "detail"
        if args.detail_src_dir:
            first_raw = raw_colors[0]
            for f in sorted((Path(args.detail_src_dir) / first_raw).iterdir(), key=nat_key):
                if f.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp"):
                    prep.process_detail_file(f, shared_det_dst, prep.DETAIL_TARGET_W)
        elif detail_dir and detail_dir.is_dir():
            imgs = sorted([f for f in detail_dir.iterdir() if f.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp")], key=nat_key)[:12]
            for f in imgs:
                prep.process_detail_file(f, shared_det_dst, prep.DETAIL_TARGET_W)
        if not list(shared_det_dst.glob("*.jpg")):
            raise SystemExit(f"{wname} prepared/detail 为空（worker 必须共享详情兜底目录非空），请提供详情图或用 --detail-src-dir")

        workers.append({
            "name": wname,
            "cat": cat_list,
            "brand": brand or "HELLO KITTY",
            "title": title,
            "osn": osn,
            "sub": gs.get("sub", ""),
            "colorBtn": "3119",
            "rows": rows,
            "colors": color_objs,
            "sizes": sizes,
            "skus": sku_tuples,
            "attr": attr,
        })

    # 分片：把连续 workers 尽量均匀分给 split 个分片
    split_n = max(1, min(int(args.split), len(workers)))
    per = math.ceil(len(workers) / split_n)
    shards = []
    for si in range(split_n):
        chunk = workers[si * per:(si + 1) * per]
        if not chunk:
            continue
        sdir = out_root / f"shard-{si+1}"
        sdir.mkdir(parents=True, exist_ok=True)
        cfg = {
            "space": f"{args.space_prefix}-{si+1}",
            "page": "p2",
            "store": args.store,
            "imgRoot": str(img_root).replace("\\", "/"),
            "workDir": str(sdir).replace("\\", "/"),
            "names": [w["name"] for w in chunk],
            "save": True,
            "stopOnError": False,
            "forbidSizeWords": ["含标"],
            "workers": chunk,
        }
        cfg_path = sdir / "cfg.json"
        cfg_path.write_text(json.dumps(cfg, ensure_ascii=False, indent=1), encoding="utf-8")
        shards.append(str(cfg_path))

    all_workers_path = out_root / "all-workers.json"
    all_workers_path.write_text(json.dumps({"workers": workers}, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"已生成 {len(workers)} 个 worker、{len(shards)} 个分片配置；每色展示图最多 {max_main} 张（有多少取多少）")
    print(f"图片根目录: {img_root}")
    print(f"汇总 workers（供成本表 --cfg）: {all_workers_path}")
    for s in shards:
        print("分片 cfg:", s)
    for w in color_count_warn:
        print("WARN:", w)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
