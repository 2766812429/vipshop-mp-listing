#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""上架完成后导出「商家编码 → 成本」对照表（2026-12-24 用户要求）。

触发规则：原上架表存在「成本」列（表头含「成本」）且能解析出已上架的商家编码时，自动输出：
  <原表目录>/<原表名>_商家编码成本.xlsx
  - Sheet「商家编码成本」：严格两列（商家编码、成本），供 ERP 绑定 / 核价直接复制使用；
  - Sheet「成本明细参考」：分组/款号、颜色、尺码、商家编码、成本、唯品价、原表行号（方便核对来源，未匹配行黄底标出）。

成本取值优先级（在原表数据行中查）：
  1. 原表「商家编码」列与该 SKU 编码完全一致；
  2. 在该 worker 的源表行范围（w.rows）内按「尺码」匹配（兼容去掉尺码里的「（含标）」后再比），
     若同时提供 vps 且原表有「唯品价」列则按唯品价二次过滤；
  3. 标准一色一码流程（非多尺码）：按 w.rows 与 SKU 列表顺序一一对应（与 table-to-config / worker-one-shot 一致）。
以上均无法唯一确定时记为「未匹配」（不瞎猜成本），并在输出与命令行报告中明确列出。

用法：
  py -3 export-sku-cost.py "<原表.xlsx>" --cfg "<relist-cfg.json 或 plan.json>" [--out "<输出.xlsx>"]
  --cfg 支持标准 relist-cfg.json（workers）和 worker-multisize 的 plan.json（products，skus 内含 sizeAlias）。
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

try:
    import openpyxl
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
    from openpyxl.utils import get_column_letter
except ImportError:  # pragma: no cover
    sys.exit("需要 openpyxl：py -3 -m pip install openpyxl")


def norm_txt(v) -> str:
    if v is None:
        return ""
    s = str(v).strip()
    if s.endswith(".0") and s[:-2].isdigit():
        s = s[:-2]
    # 去掉供货备注括号（含标、含防伪码等）和多余空格，便于和前端干净尺码对齐
    s = re.sub(r"（[^）]*）|\([^)]*\)|【[^】]*】", "", s).replace(" ", "")
    return s


def size_signature(value) -> tuple[str, ...]:
    """提取尺寸数字，兼容 150*200 与 150x200、带 cm 或展示前缀的别名。"""
    text = norm_txt(value).lower().replace("×", "x")
    return tuple(re.findall(r"\d+(?:\.\d+)?", text))


def size_prefix(value) -> str:
    """返回 1.2m/1.5m/1.8m 等床宽前缀，用于原表省略被套尺寸时消歧。"""
    match = re.search(r"(\d+\.\d+)(?:\s*m|\s*米|\s*床)?", norm_txt(value).lower())
    return match.group(1) if match else ""


def fmt_num(v):
    if v is None or v == "":
        return None
    if isinstance(v, (int, float)):
        f = float(v)
        return int(f) if f.is_integer() else round(f, 4)
    s = str(v).strip()
    try:
        f = float(s)
        return int(f) if f.is_integer() else round(f, 4)
    except Exception:
        return s


def worker_items(w: dict) -> list[dict]:
    """从 worker（或 plan product）提取 [{code, sizeAlias, colorAlias, vps}]，保持顺序。"""
    out = []
    skus = w.get("skus")
    final_codes = w.get("finalCodes") if isinstance(w.get("finalCodes"), list) else None
    if isinstance(skus, list) and skus and isinstance(skus[0], dict):
        for i, s in enumerate(skus):
            code = (final_codes[i] if final_codes and i < len(final_codes) and final_codes[i] else None) or s.get("code") or s.get("barcode")
            if not code:
                continue
            out.append({
                "code": str(code).strip(),
                "sizeAlias": s.get("sizeAlias") or s.get("size") or "",
                "colorAlias": s.get("colorAlias") or s.get("alias") or s.get("color") or "",
                "vps": s.get("vps") or w.get("sku", {}).get("vps") if isinstance(w.get("sku"), dict) else s.get("vps"),
            })
        return out
    colors = w.get("colors")
    if isinstance(colors, list):
        for c in colors:
            if isinstance(c, (list, tuple)) and len(c) >= 2:
                btn_or_alias, code = c[0], c[1]
            elif isinstance(c, dict):
                btn_or_alias, code = c.get("btn") or c.get("id") or c.get("color"), c.get("code")
            else:
                continue
            if code:
                out.append({
                    "code": str(code).strip(),
                    "sizeAlias": w.get("sizeAlias") or "",
                    "colorAlias": "",
                    "btn": btn_or_alias,
                    "vps": w.get("sku", {}).get("vps") if isinstance(w.get("sku"), dict) else "",
                })
        return out
    # 兜底：表内 G 列编码 + rows（单色单码旧表）
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description="导出商家编码-成本对照表（有成本列时）")
    ap.add_argument("xlsx", help="原上架表 .xlsx")
    ap.add_argument("--cfg", required=True, help="relist-cfg.json 或 plan.json")
    ap.add_argument("--out", default="", help="输出 xlsx 路径（默认 <原表名>_商家编码成本.xlsx）")
    args = ap.parse_args()

    src = Path(args.xlsx).resolve()
    cfg = json.loads(Path(args.cfg).read_text(encoding="utf-8"))
    workers = cfg.get("workers") or cfg.get("products") or []
    if not workers:
        print(f"配置无 workers/products，跳过成本表：{args.cfg}")
        return 0

    # data_only=True 取公式缓存值（成本列常为数值或公式）；公式无缓存再回退普通模式
    wb = openpyxl.load_workbook(str(src), data_only=True)
    ws = wb.worksheets[0]
    wb_f = openpyxl.load_workbook(str(src), data_only=False)
    ws_f = wb_f.worksheets[0]

    header_row = 1
    headers = []
    for r in range(1, min(ws.max_row, 15) + 1):
        hs = [str(ws.cell(r, c).value or "").strip() for c in range(1, ws.max_column + 1)]
        if any(h == "成本" or h == "成本价" or "成本" in h for h in hs) and any(
            "编码" in h or "唯品价" in h or "尺码" in h for h in hs
        ):
            header_row, headers = r, hs
            break
    if not headers:
        print("原表未找到含「成本」的表头，按规则不生成成本表。")
        return 0

    def find_col(pred):
        for i, h in enumerate(headers, start=1):
            if h and pred(h):
                return i
        return None

    col_cost = find_col(lambda h: h in ("成本", "成本价")) or find_col(lambda h: "成本" in h)
    col_code = find_col(lambda h: h in ("商家编码", "编码", "货号编码"))
    col_size = find_col(lambda h: "尺码" in h or "规格" in h)
    vps_candidates = [i for i, h in enumerate(headers, 1) if h == "唯品价" or "唯品价" in h]
    col_vps = vps_candidates[0] if vps_candidates else None
    col_url = find_col(lambda h: "外网" in h or "链接" in h or h.lower() == "url")
    if not col_cost:
        print("原表无成本列，按规则不生成成本表。")
        return 0

    all_data_rows = [r for r in range(header_row + 1, ws.max_row + 1)]
    if len(vps_candidates) > 1:
        # 原表可能有多个「唯品价」列，选数据行实际有值最多的列，避免读到空的利润表列。
        col_vps = max(vps_candidates, key=lambda c: sum(ws.cell(r, c).value not in (None, "") for r in all_data_rows))

    row_urls = {}
    current_url = ""
    for r in all_data_rows:
        if col_url:
            value = ws.cell(r, col_url).value
            if value:
                current_url = str(value).strip()
        row_urls[r] = current_url

    def row_info(r: int) -> dict:
        raw_cost = ws.cell(r, col_cost).value
        cost = fmt_num(raw_cost)
        if isinstance(cost, str):
            fv = ws_f.cell(r, col_cost).value  # 公式未缓存时给提示，成本用原公式文本不如标未匹配
            cost = None
        return {
            "row": r,
            "cost": cost,
            "raw_code": norm_txt(ws.cell(r, col_code).value) if col_code else "",
            "size": norm_txt(ws.cell(r, col_size).value) if col_size else "",
            "size_signature": size_signature(ws.cell(r, col_size).value) if col_size else (),
            "vps": fmt_num(ws.cell(r, col_vps).value) if col_vps else None,
            "source_url": row_urls.get(r, ""),
        }

    row_map = {r: row_info(r) for r in all_data_rows}

    results = []  # {group, osn, color, size, code, cost, vps, src_row, note}
    for w in workers:
        group = w.get("name", "")
        osn = w.get("osn") or w.get("vendorOsn") or ""
        items = worker_items(w)
        if not items:
            # 单 sku 无 colors 兜底（按 w.rows 展开编码不推荐，无法确定编码则跳过并告警）
            if w.get("rows") and col_code:
                for r in w["rows"]:
                    ri = row_map.get(int(r))
                    if ri and ri["raw_code"]:
                        results.append({"group": group, "osn": osn, "color": "", "size": ri["size"],
                                        "code": ri["raw_code"], "cost": ri["cost"], "vps": ri["vps"], "src_row": r, "note": ""})
            continue

        source = w.get("source") or {}
        source_url = source.get("url", "") if isinstance(source, dict) else str(source)
        if w.get("rows"):
            cand_rows = [int(r) for r in w["rows"] if int(r) in row_map]
        elif source_url and col_url:
            # 多色拆分配置通常没有 rows，按来源 URL 收敛到原表的对应数据块，避免全表误配。
            cand_rows = [r for r in all_data_rows if row_map[r]["source_url"] == source_url]
        else:
            cand_rows = list(all_data_rows)
        multi_size = bool(w.get("sizes")) or any(it["sizeAlias"] for it in items)

        for idx, it in enumerate(items):
            code = it["code"]
            code_norm = norm_txt(code)
            matched_row, note = None, ""

            # 1) 原表商家编码完全一致（且非模板占位「颜色/尺码」字样）
            exact = [r for r in cand_rows if row_map[r]["raw_code"] and row_map[r]["raw_code"] == code_norm]
            if len(exact) == 1:
                matched_row = exact[0]

            # 1.5) 多尺码 worker 位置精确映射：顺序为 颜色外层×尺码内层，第 idx 个 SKU 对应 w.rows[idx % len(w.sizes)]
            w_rows = [int(r) for r in (w.get("rows") or [])]
            w_sizes = w.get("sizes") if isinstance(w.get("sizes"), list) else []
            if matched_row is None and len(w_rows) == len(w_sizes) and len(w_sizes) > 0:
                pos_r = w_rows[idx % len(w_sizes)]
                if pos_r in row_map:
                    vps_ok = True
                    if col_vps and it.get("vps") not in (None, "") and row_map[pos_r]["vps"] is not None:
                        try:
                            vps_ok = abs(float(str(it["vps"])) - float(row_map[pos_r]["vps"])) < 0.01
                        except Exception:
                            vps_ok = True
                    if vps_ok:
                        matched_row = pos_r
                        note = "按尺码位置 i%len(sizes) 精确对应"

            # 2) 尺码别名匹配（仅多尺码或尺寸信息明确时，避免单色单码误配）
            if matched_row is None and it["sizeAlias"] and col_size:
                sa = norm_txt(it["sizeAlias"])
                sig = size_signature(it["sizeAlias"])
                prefix = size_prefix(it["sizeAlias"])
                by_size = [r for r in cand_rows if row_map[r]["size"] and (
                    row_map[r]["size"] == sa
                    or sa in row_map[r]["size"]
                    or row_map[r]["size"] in sa
                    or (sig and row_map[r]["size_signature"] == sig)
                    or (prefix and size_prefix(row_map[r]["size"]) == prefix)
                )]
                if col_vps and it.get("vps") not in (None, ""):
                    try:
                        vnum = float(str(it["vps"]))
                        by_vps = [r for r in by_size if row_map[r]["vps"] is not None and abs(float(row_map[r]["vps"]) - vnum) < 0.01]
                        if by_vps:
                            by_size = by_vps
                    except Exception:
                        pass
                if not by_size and col_vps and it.get("vps") not in (None, ""):
                    try:
                        vnum = float(str(it["vps"]))
                        price_rows = [r for r in cand_rows if row_map[r]["vps"] is not None and abs(float(row_map[r]["vps"]) - vnum) < 0.01]
                        if prefix:
                            prefix_rows = [r for r in price_rows if size_prefix(row_map[r]["size"]) == prefix]
                            if prefix_rows:
                                price_rows = prefix_rows
                        by_size = price_rows
                    except Exception:
                        pass
                if len(by_size) == 1:
                    matched_row = by_size[0]
                    note = "按尺码匹配原表行"

            # 3) 标准一色一码顺序对应（table-to-config / worker-one-shot 均按 w.rows 顺序对齐）
            if matched_row is None and not multi_size and w.get("rows") and len(cand_rows) == len(items) and idx < len(cand_rows):
                matched_row = cand_rows[idx]
                note = "按行序对应"

            if matched_row is not None:
                ri = row_map[matched_row]
                results.append({"group": group, "osn": osn, "color": it["colorAlias"], "size": it["sizeAlias"] or ri["size"],
                                "code": code, "cost": ri["cost"], "vps": ri["vps"], "src_row": matched_row, "note": note if ri["cost"] is not None else "该行成本为空"})
            else:
                results.append({"group": group, "osn": osn, "color": it["colorAlias"], "size": it["sizeAlias"],
                                "code": code, "cost": None, "vps": it.get("vps"), "src_row": None, "note": "未匹配到唯一原表成本行，请人工补填"})

    out = Path(args.out).resolve() if args.out else src.parent / f"{src.stem}_商家编码成本.xlsx"
    owb = openpyxl.Workbook()
    s1 = owb.active
    s1.title = "商家编码成本"
    s2 = owb.create_sheet("成本明细参考")

    thin = Side(style="thin", color="D9E1F2")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    head_fill = PatternFill("solid", fgColor="2B6CB0")
    head_font = Font(name="微软雅黑", size=10, bold=True, color="FFFFFF")
    body_font = Font(name="微软雅黑", size=10)
    warn_fill = PatternFill("solid", fgColor="FFF3CD")

    s1.append(["商家编码", "成本"])
    s2.append(["分组", "款号", "颜色", "尺码", "商家编码", "成本", "唯品价", "原表行号", "备注"])
    for s in (s1, s2):
        for c in s[1]:
            c.fill, c.font, c.border = head_fill, head_font, border
            c.alignment = Alignment(horizontal="center", vertical="center")
        s.freeze_panes = "A2"
        s.row_dimensions[1].height = 22

    unmatched = []
    seen_s1 = set()
    for r in results:
        if r["code"] not in seen_s1:
            seen_s1.add(r["code"])
            s1.append([r["code"], r["cost"] if r["cost"] is not None else "未匹配"])
        s2.append([r["group"], r["osn"], r["color"], r["size"], r["code"],
                   r["cost"] if r["cost"] is not None else "未匹配",
                   float(r["vps"]) if r["vps"] not in (None, "") and str(r["vps"]).replace(".", "", 1).isdigit() else r["vps"],
                   r["src_row"], r["note"]])
        if r["cost"] is None:
            unmatched.append(r["code"])
            for s in (s1, s2):
                for c in s[s.max_row]:
                    c.fill = warn_fill

    for s in (s1, s2):
        for row in s.iter_rows(min_row=2):
            for c in row:
                c.font = body_font
                c.border = border
                if (s.title == "商家编码成本" and c.column == 1) or (s.title == "成本明细参考" and c.column == 5):
                    c.number_format = "@"
        s.auto_filter.ref = s.dimensions

    # 成本列数值格式
    for r in range(2, s1.max_row + 1):
        s1.cell(r, 2).number_format = "0.##"
    for r in range(2, s2.max_row + 1):
        s2.cell(r, 6).number_format = "0.##"
        s2.cell(r, 7).number_format = "0.##"

    for col, wdt in (("A", 44), ("B", 12)):
        s1.column_dimensions[col].width = wdt
    for col, wdt in (("A", 8), ("B", 18), ("C", 28), ("D", 24), ("E", 44), ("F", 10), ("G", 10), ("H", 10), ("I", 30)):
        s2.column_dimensions[col].width = wdt

    try:
        owb.save(str(out))
    except PermissionError:
        # 用户常在 WPS 里开着上一次的成本表；被占用时自动另存带时分秒的文件名，避免脚本报错中断
        from datetime import datetime
        alt = out.with_name(f"{out.stem}_{datetime.now().strftime('%H%M%S')}{out.suffix}")
        owb.save(str(alt))
        print(f"提示：原输出文件正被 WPS/Excel 占用，已自动另存为：{alt.name}")
        out = alt
    total_cost_rows = sum(1 for r in results if r["cost"] is not None)
    unique_codes_cnt = len({r["code"] for r in results})
    print(f"成本对照表已生成：{out}")
    print(f"  Sheet1 唯一编码 {unique_codes_cnt} 个（明细 {len(results)} 行），匹配成本 {total_cost_rows} 行，未匹配 {len(unmatched)} 个")
    if unmatched:
        print("  【待人工补成本编码】" + "、".join(unmatched[:20]) + ("…" if len(unmatched) > 20 else ""))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
