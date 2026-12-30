#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""按旺店通/ERP 货品档案导入模板生成货品导入表（.xls）——2026-12-24 用户要求。

用户规则：
  - 只保留商家编码「非 仓- 开头」的行（`仓-` 开头的仓库自建编码不入表）；
  - 按模板表头名定位列（默认 60 列模板 `1.xls` 的列名）：
      商家编码 / 货品编号 / 货品名称 / 规格名称  -> 全部填商家编码（文本格式 @）
      品牌                                      -> 填对应品牌（取原上架表对应行的「品牌」列，如 HELLO KITTY）
      零售价                                    -> 填数值 0
      其他所有列                                -> 留空（不脑补条码/简称/价格等）
  - 数据来源必须是线上最新生效的商家编码（优先从 --cfg 计划/配置读取，或 --codes-from 成本表第一列），
    禁止直接用原上架表 G 列的占位示例文本（如「暮思-颜色-尺码」）。
  - 模板为 .xls 二进制格式（openpyxl 不支持）：先 shutil.copy2 复制模板原件到目标位置（绝不改动原模板），
    再用 Python + pywin32 COM（Ket.Application）写入并保存，完整保留 .xls 格式与样式。
    若用户正开着输出文件（WPS 锁文件），自动另存 `<原名>_HHMMSS.xls` 并打印实际路径。

用法：
  py -3 export-erp-goods.py --xlsx "<原上架表.xlsx>" --cfg "<relist-cfg.json 或 plan.json>" [--tpl "F:/Downloads/1.xls"] [--out "<输出.xls>"]
  py -3 export-erp-goods.py --xlsx "<原上架表.xlsx>" --codes-from "<xxx_商家编码成本.xlsx>" --tpl "<模板.xls>" [--out "<输出.xls>"]
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
from datetime import datetime
from pathlib import Path

try:
    import openpyxl
except ImportError:  # pragma: no cover
    raise SystemExit("需要 openpyxl：py -3 -m pip install openpyxl")


def norm_txt(v) -> str:
    if v is None:
        return ""
    s = str(v).strip().replace("（含标）", "").replace("(含标)", "").replace(" ", "")
    if s.endswith(".0") and s[:-2].isdigit():
        s = s[:-2]
    return s


def collect_skus(cfg: dict) -> list[dict]:
    """返回 [{code, sizeAlias, vps, group}]"""
    items = []
    for w in (cfg.get("workers") or cfg.get("products") or []):
        group = w.get("name", "")
        skus = w.get("skus")
        final_codes = w.get("finalCodes") if isinstance(w.get("finalCodes"), list) else None
        if isinstance(skus, list) and skus and isinstance(skus[0], dict):
            for i, s in enumerate(skus):
                code = (final_codes[i] if final_codes and i < len(final_codes) and final_codes[i] else None) or s.get("code") or s.get("barcode")
                if code:
                    items.append({"code": str(code).strip(), "sizeAlias": s.get("sizeAlias") or s.get("size") or "",
                                  "vps": s.get("vps"), "group": group})
        elif isinstance(w.get("colors"), list):
            for c in w["colors"]:
                code = c[1] if isinstance(c, (list, tuple)) and len(c) >= 2 else (c.get("code") if isinstance(c, dict) else None)
                if code:
                    items.append({"code": str(code).strip(), "sizeAlias": w.get("sizeAlias") or "", "vps": w.get("sku", {}).get("vps") if isinstance(w.get("sku"), dict) else None, "group": group})
        if w.get("rows"):
            for it in items:
                if "rows" not in it and it["group"] == group:
                    it["rows"] = [int(r) for r in w["rows"]]
    return items


def main() -> int:
    ap = argparse.ArgumentParser(description="按模板生成 ERP 货品导入 .xls（排除 仓-，仅填指定 6 列）")
    ap.add_argument("--xlsx", required=True, help="原上架表 .xlsx（用于读取「品牌」对应关系）")
    ap.add_argument("--cfg", default="", help="relist-cfg.json 或 plan.json")
    ap.add_argument("--codes-from", default="", help="或从成本表 Sheet1 A 列读取已核对编码")
    ap.add_argument("--tpl", default="", help="ERP 导入模板 .xls 路径（可选；默认优先用技能内置 references/erp-wdt-template.xls）")
    ap.add_argument("--out", default="", help="输出 .xls 路径，默认与原表同目录 `货品导入_商家编码.xls`")
    args = ap.parse_args()

    src_xlsx = Path(args.xlsx).resolve()
    if args.tpl:
        tpl = Path(args.tpl).resolve()
    else:
        builtin_tpl = Path(__file__).resolve().parent.parent / "references" / "erp-wdt-template.xls"
        if builtin_tpl.is_file():
            tpl = builtin_tpl
        else:
            cand = [p for p in sorted(src_xlsx.parent.glob("*.xls")) if p.stat().st_size > 0 and open(p, "rb").read(8).hex() == "d0cf11e0a1b11ae1"]
            if not cand:
                raise SystemExit("未找到 ERP 导入模板，请显式传 --tpl")
            tpl = cand[0]
    if not tpl.is_file():
        raise SystemExit(f"找不到 ERP 导入模板：{tpl}")
    out = Path(args.out).resolve() if args.out else src_xlsx.parent / "货品导入_商家编码.xls"
    if out == tpl:
        raise SystemExit("输出路径不能与模板原件相同（禁止覆盖用户模板）")

    wb_s = openpyxl.load_workbook(str(src_xlsx), data_only=True, read_only=True)
    ws_s = wb_s.worksheets[0]
    header_row = 1
    headers = []
    for r in range(1, min(ws_s.max_row, 12) + 1):
        hs = [str(ws_s.cell(r, c).value or "").strip() for c in range(1, ws_s.max_column + 1)]
        if "品牌" in hs:
            header_row, headers = r, hs
            break
    col_brand = headers.index("品牌") + 1 if "品牌" in headers else 1
    col_size = (headers.index("尺码") + 1) if "尺码" in headers else None
    col_vps = (headers.index("唯品价") + 1) if "唯品价" in headers else None
    brand_by_row = {}
    for r in range(header_row + 1, ws_s.max_row + 1):
        b = ws_s.cell(r, col_brand).value
        if b and str(b).strip():
            brand_by_row[r] = str(b).strip()
    default_brand = next(iter(brand_by_row.values()), "")
    size_info = {}
    for r in range(header_row + 1, ws_s.max_row + 1):
        sv = norm_txt(ws_s.cell(r, col_size).value) if col_size else ""
        vv = ws_s.cell(r, col_vps).value if col_vps else None
        if r in brand_by_row:
            size_info[r] = (sv, vv)
    wb_s.close()

    rows_to_write = []  # [(code, brand)]
    if args.codes_from:
        wb_c = openpyxl.load_workbook(args.codes_from, data_only=True, read_only=True)
        ws_c = wb_c.worksheets[0]
        for row in ws_c.iter_rows(min_row=2, values_only=True):
            if row and row[0]:
                rows_to_write.append((str(row[0]).strip(), default_brand))
        wb_c.close()
    elif args.cfg:
        cfg = json.loads(Path(args.cfg).read_text(encoding="utf-8"))
        for it in collect_skus(cfg):
            brand = default_brand
            cand = it.get("rows") or list(size_info.keys())
            if it["sizeAlias"] and col_size:
                sa = norm_txt(it["sizeAlias"])
                matched = [r for r in cand if r in size_info and size_info[r][0] and (size_info[r][0] == sa or sa in size_info[r][0])]
                if len(matched) >= 1:
                    brand = brand_by_row.get(matched[0], brand)
            rows_to_write.append((it["code"], brand))
    else:
        raise SystemExit("必须提供 --cfg 或 --codes-from 作为商家编码来源")

    # 过滤仓-、去空、保序去重
    seen = set()
    final_rows = []
    for code, brand in rows_to_write:
        if not code or code.startswith("仓-") or code in seen:
            continue
        seen.add(code)
        final_rows.append((code, brand))
    if not final_rows:
        raise SystemExit("过滤后没有任何非「仓-」的商家编码，未生成文件")

    shutil.copy2(str(tpl), str(out))

    # 检查 WPS et.exe 是否已在运行（中文 Windows tasklist 输出是 GBK，必须按 gbk 解码）
    try:
        had_et = "et.exe" in subprocess.check_output(["tasklist", "/FI", "IMAGENAME eq et.exe"], stderr=subprocess.DEVNULL).decode("gbk", "ignore")
    except Exception:
        had_et = True  # 拿不准时不 Quit，避免关掉用户正在用的 WPS

    import win32com.client as win32  # type: ignore

    def write_file(target: Path):
        app = win32.Dispatch("Ket.Application")
        app.Visible = False
        app.DisplayAlerts = False
        wb = app.Workbooks.Open(str(target))
        try:
            ws = wb.Worksheets(1)
            hdr_map = {}
            used_cols = int(ws.UsedRange.Columns.Count)
            for c in range(1, used_cols + 1):
                v = ws.Cells(1, c).Value
                if v:
                    hdr_map[str(v).strip()] = c
            required = ["商家编码", "货品编号", "货品名称", "品牌", "规格名称", "零售价"]
            missing = [k for k in required if k not in hdr_map]
            if missing:
                raise RuntimeError(f"模板缺少必要表头列：{missing}（实际表头：{hdr_map}）")
            # 2026-12-28：物理删除第 2 行起全部旧数据行（ClearContents 会留 BIFF 维度虚高导致 xlrd.nrows 偏大）
            last_used_row = int(ws.UsedRange.Rows.Count)
            ws.Rows(f"2:{max(last_used_row + 5, 500)}").Delete()
            for i, (code, brand) in enumerate(final_rows, start=2):
                for name in ("商家编码", "货品编号", "货品名称", "规格名称"):
                    cell = ws.Cells(i, hdr_map[name])
                    cell.NumberFormat = "@"
                    cell.Value2 = code
                cb = ws.Cells(i, hdr_map["品牌"])
                cb.NumberFormat = "@"
                cb.Value2 = brand
                ws.Cells(i, hdr_map["零售价"]).Value2 = 0
            wb.Save()
        finally:
            wb.Close(False)
            if not had_et:
                app.Quit()

    try:
        write_file(out)
    except Exception as e:
        msg = str(e).lower()
        if "permission" in msg or "locked" in msg or "拒绝" in msg or "占用" in msg or (out.exists() is False):
            alt = out.with_name(f"{out.stem}_{datetime.now().strftime('%H%M%S')}{out.suffix}")
            shutil.copy2(str(tpl), str(alt))
            write_file(alt)
            print(f"提示：原输出文件被占用，已自动另存为：{alt}")
            out = alt
        else:
            raise

    # xlrd 回读校验：仅 6 列非空、A=B=C=U、无 仓-、零售价=0
    import xlrd  # type: ignore
    b = xlrd.open_workbook(str(out))
    sh = b.sheet_by_index(0)
    hdr = sh.row_values(0)
    non_empty_cols = set()
    if sh.nrows != 1 + len(final_rows):
        raise AssertionError(f"总行数不符：{sh.nrows} != 1 + {len(final_rows)}（可能有旧数据行未清干净）")
    for r in range(1, sh.nrows):
        row = sh.row_values(r)
        code = str(row[0])
        if not code or code.startswith("仓-"):
            raise AssertionError(f"第{r+1}行商家编码异常：{code}")
        for c, v in enumerate(row):
            if v not in ("", None):
                non_empty_cols.add(c)
        if not (row[1] == code and row[2] == code and row[hdr.index("规格名称")] == code and row[hdr.index("零售价")] == 0):
            raise AssertionError(f"第{r+1}行字段值不符合规则：{row[:26]}")
    expected_cols = {hdr.index(k) for k in ("商家编码", "货品编号", "货品名称", "品牌", "规格名称", "零售价")}
    if non_empty_cols != expected_cols:
        raise AssertionError(f"非空列超出预期：{sorted(non_empty_cols)} != {sorted(expected_cols)}")

    print(f"货品导入表已生成：{out}")
    print(f"  共 {sh.nrows - 1} 行（已排除「仓-」开头）；模板 {sh.ncols} 列中仅 {len(non_empty_cols)} 个指定列非空，校验全部通过")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
