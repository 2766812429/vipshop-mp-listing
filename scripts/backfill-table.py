#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""上架结果自动回填：生成 <表名>_已上架.xlsx（新增/更新「备注」「SPU」两列）。

2026-12-21 新增：
  - 原表不动（保留 WPS cellimages 嵌图），用 zip 手术只改 sheet1.xml；
  - 每个数据块（relist-cfg 的 worker）把「备注」「SPU」写到该块所有 SKU 行；
  - 备注自动汇总：图搜来源/缓存、SKU 颜色映射、展示图/详情图张数、
    透明底图结果（失败项会写明「XX生成失败已跳过（选填）」）、执行标准/许可证、列表核对结果；
  - 可用 work/backfill-notes.json（{name: "补充说明"}）或 worker._note 追加人工备注。

用法：
  py -3 backfill-table.py "<原表.xlsx>" --cfg "<BASE>/relist-cfg.json" --verify "<BASE>/work/verify-result.json" --out "<BASE>/xxx_已上架.xlsx"
  --slim：备注改用 work/slim-notes.json（{name: 三段式文本}）整段替换，适合「只写问题」的干净备注
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape

try:
    import openpyxl
except ImportError:  # pragma: no cover
    sys.exit("需要 openpyxl：py -3 -m pip install openpyxl")


def col_letter(n: int) -> str:
    s = ""
    while n > 0:
        n, r = divmod(n - 1, 26)
        s = chr(65 + r) + s
    return s


def load_json(path: Path, default=None):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default if default is not None else {}


def build_note(w: dict, ctx: dict) -> str:
    name = w.get("name", "")
    parts = []

    # 1) 图搜/外链来源
    hunt = (ctx["hunt"].get(name) or {})
    manifest = (ctx["manifest"].get(name) or {})
    if hunt.get("cacheHit"):
        parts.append(f"图搜同款：缓存命中（款号 {hunt.get('cacheKey', '')}）→ {hunt.get('chosen', '')}")
    elif hunt.get("chosen") or manifest.get("url"):
        url = hunt.get("chosen") or manifest.get("url", "")
        title = (manifest.get("title") or (hunt.get("autoPicked") or {}).get("title") or "").strip()
        how = "自动匹配" if hunt.get("autoMatched") else "人工选定"
        parts.append(f"图搜同款：{title[:60] + ' ' if title else ''}{url}（{how}）")
    elif w.get("url"):
        parts.append(f"外链：{w['url']}")
    else:
        parts.append("外网连接为空：未采集到同款素材（仅表格图）")

    # 2) SKU / 颜色
    alias = isinstance(w.get("skus"), list)
    if alias and w.get("skus"):
        parts.append(f"{len(w['skus'])}个SKU用别名色：" + "、".join(f"{s.get('alias') or s.get('colorAlias') or ''}={s.get('code')}" for s in w["skus"][:12]) + (f" 等{len(w['skus'])}条" if len(w['skus']) > 12 else ""))
    elif w.get("colors"):
        parts.append(f"{len(w['colors'])}个SKU标准色：" + "、".join(f"{c[0]}={c[1]}" for c in w["colors"]))

    # 3) 图片
    disp = len(w.get("displayFiles") or [])
    det = len(w.get("detailFiles") or [])
    parts.append(f"展示图{disp + 1}张/面板（该色表格SKU图+{disp}张同款图）、详情图{det}张/面板")

    # 4) 透明底图（失败必须体现在备注）
    trans = ctx["trans"].get(name)
    if trans is None:
        parts.append("透明底图：未生成/未记录")
    else:
        failed = [r for r in trans if r.get("status") != "done"]
        if not failed:
            parts.append("透明底图：款图+各色已生成")
        else:
            def label_of(r):
                if r.get("label"):
                    return r["label"]
                k = str(r.get("key") or "")
                if k == "spu":
                    return "款图"
                m = re.match(r"sku(\d+)$", k)
                return f"颜色{int(m.group(1)) + 1}" if m else k
            f_txt = "、".join(f"{label_of(r)}生成失败已跳过（选填）" for r in failed)
            rest = "其余已生成" if len(failed) < len(trans) else ""
            parts.append("透明底图：" + f_txt + (("；" + rest) if rest else ""))

    # 5) 模板/标准/许可证等关键填写项
    tmpl = w.get("_template") or ""
    texts = w.get("texts") or {}
    bits = []
    if tmpl:
        bits.append(f"类目模板 {tmpl} 预填")
    for k in ("执行标准", "执行标准-旧", "工业产品生产许可证编号"):
        if texts.get(k):
            bits.append(f"{k}：{texts[k]}")
    if bits:
        parts.append("；".join(bits))

    # 6) 列表核对
    v = ctx["verify"].get(name) or {}
    if v.get("spu"):
        parts.append(f"列表核对：{v.get('spu')} 唯品价{v.get('price', '')} 现货{v.get('stock', '')} {v.get('status', '')}".strip())

    # 7) 自拟项提醒
    parts.append("【自拟项·待确认】标题、副标题、颜色对应/别名命名为自拟；提审前请核对属性与实物一致")

    extra = (ctx["notes"].get(name) or w.get("_note") or "").strip()
    if extra:
        parts.append(extra)
    return "；".join(parts)


def update_sheet_xml(xml: str, header_row: int, col_note: int, col_spu: int, rows_vals: dict[int, tuple[str, str]]) -> str:
    """在 sheet1.xml 里写入/替换 备注/SPU 两列（inlineStr）。rows_vals: 行号 -> (备注, SPU)"""
    L1, L2 = col_letter(col_note), col_letter(col_spu)
    max_col = max(col_note, col_spu)

    # dimension
    m = re.search(r'<dimension ref="A1:([A-Z]+)(\d+)"', xml)
    if m:
        xml = xml.replace(m.group(0), f'<dimension ref="A1:{col_letter(max_col)}{m.group(2)}"', 1)

    def cell_xml(ref: str, text: str, style: str = "1") -> str:
        return f'<c r="{ref}" s="{style}" t="inlineStr"><is><t>{escape(text)}</t></is></c>'

    def repl_row(mo):
        row = mo.group(0)
        r = int(mo.group(1))
        # 2026-12-22 修复：空行可能是自闭合 <row .../>，不展开成 </row> 时新单元格插不进去
        if row.endswith("/>"):
            row = row[:-2] + "></row>"
        row = re.sub(r'spans="1:\d+"', f'spans="1:{max_col}"', row)
        vals = None
        if r == header_row:
            vals = ("备注", "SPU")
        elif r in rows_vals:
            vals = rows_vals[r]
        if vals is None:
            return row
        for col, text in ((col_note, vals[0]), (col_spu, vals[1])):
            L = col_letter(col)
            ref = f"{L}{r}"
            existing = re.search(rf'<c r="{ref}"[^>]*?(?:/>|>.*?</c>)', row, re.S)
            if existing:
                sm = re.search(r's="(\d+)"', existing.group(0))
                newc = cell_xml(ref, text, sm.group(1) if sm else "1")
                row = row[:existing.start()] + newc + row[existing.end():]
            else:
                # 插到该行最后一个单元格之后（新增列在末尾）
                row = row.replace("</row>", cell_xml(ref, text) + "</row>")
        return row

    # 2026-12-22 修复：空行可能是自闭合 <row .../>（如原表第 4 行），
    # 直接跑 <row[^>]*>.*?</row> 会把自闭合行和下一行吞成一条匹配（group(1) 是空行号）→ 下一行漏写。
    # 先统一把自闭合 row 展开成 <row ...></row>，再按行匹配。
    xml = re.sub(r'<row r="(\d+)"[^>]*/>', lambda m: m.group(0)[:-2] + "></row>", xml)
    xml = re.sub(r'<row r="(\d+)"[^>]*>.*?</row>', repl_row, xml, flags=re.S)
    return xml


def main() -> int:
    ap = argparse.ArgumentParser(description="上架结果回填：生成 _已上架.xlsx（保留 WPS 嵌图）")
    ap.add_argument("xlsx", help="原上架表 .xlsx")
    ap.add_argument("--cfg", default="", help="relist-cfg.json")
    ap.add_argument("--verify", default="", help="work/verify-result.json")
    ap.add_argument("--work", default="", help="work 目录（读 trans-*.json / backfill-notes.json）")
    ap.add_argument("--hunt", default="", help="image-hunt-result.json")
    ap.add_argument("--manifest", default="", help="image-hunt-manifest.json")
    ap.add_argument("--notes", default="", help="补充备注 JSON {name: text}")
    ap.add_argument("--slim", action="store_true", help="slim 模式：work/slim-notes.json 的文本作为整段备注（三段式、不拼自动流水账；缺省回退自动备注）")
    ap.add_argument("--out", default="", help="输出 xlsx，默认 <原表名>_已上架.xlsx")
    args = ap.parse_args()

    src = Path(args.xlsx).resolve()
    base = src.parent
    out = Path(args.out).resolve() if args.out else base / (src.stem + "_已上架.xlsx")
    if out == src:
        sys.exit("输出不能覆盖原表")
    cfg_path = Path(args.cfg) if args.cfg else base / "relist-cfg.json"
    work = Path(args.work) if args.work else base / "work"
    verify = load_json(Path(args.verify) if args.verify else work / "verify-result.json", {})
    hunt = load_json(Path(args.hunt) if args.hunt else base / "image-hunt-result.json", {})
    manifest = load_json(Path(args.manifest) if args.manifest else base / "image-hunt-manifest.json", {})
    notes = load_json(Path(args.notes) if args.notes else work / "backfill-notes.json", {})
    cfg = load_json(cfg_path, {})
    workers = cfg.get("workers") or []
    if not workers:
        sys.exit(f"配置里没有 workers：{cfg_path}")

    ctx = {"verify": verify, "hunt": hunt, "manifest": manifest, "notes": notes, "trans": {}}
    for w in workers:
        tp = work / f"trans-{w['name']}.json"
        if tp.exists():
            try:
                ctx["trans"][w["name"]] = json.loads(tp.read_text(encoding="utf-8"))
            except Exception:
                pass

    # 读表头定位列
    wb = openpyxl.load_workbook(str(src), data_only=False)
    ws = wb.active
    header_row = 1
    for r in range(1, min(ws.max_row, 12) + 1):
        hs = [str(ws.cell(r, c).value or "").strip() for c in range(1, ws.max_column + 1)]
        if any(k in hs for k in ("商家编码", "编码", "唯品价", "图片")):
            header_row = r
            headers = hs
            break
    else:
        sys.exit("找不到表头行")
    max_col = len(headers)
    col_note = headers.index("备注") + 1 if "备注" in headers else max_col + 1
    col_spu = headers.index("SPU") + 1 if "SPU" in headers else (max_col + 2 if col_note == max_col + 1 else max_col + 1)
    if col_note == col_spu:
        col_spu = max_col + 2
    wb.close()

    slim = load_json(work / "slim-notes.json", {}) if args.slim else {}

    def _trans_fail_txt(name):
        failed = [r for r in (ctx["trans"].get(name) or []) if r.get("status") != "done"]
        if not failed:
            return ""
        def _lab(r):
            if r.get("label"):
                return r["label"]
            k = str(r.get("key") or "")
            if k == "spu":
                return "款图"
            m = re.match(r"sku(\d+)$", k)
            return f"颜色{int(m.group(1)) + 1}" if m else k
        return "\n【透明底图】" + "、".join(f"{_lab(r)}生成失败已跳过（选填）" for r in failed)

    rows_vals: dict[int, tuple[str, str]] = {}
    for w in workers:
        name = w.get("name", "")
        note = (str(slim.get(name) or "").strip() if args.slim else "")
        if note:
            note += _trans_fail_txt(name)   # slim 模式：人工三段式文本为准，只自动追加透明底图失败项
        else:
            note = build_note(w, ctx)
        spu = (verify.get(name) or {}).get("spu", "")
        for r in (w.get("rows") or []):
            row_no = int(r)
            previous = rows_vals.get(row_no)
            if not previous:
                rows_vals[row_no] = (note, spu)
                continue
            old_note, old_spu = previous
            merged_note = old_note if not note or note == old_note else (old_note + "\n" + note)
            merged_spu = old_spu if not spu or spu == old_spu else (old_spu + "；" + spu)
            rows_vals[row_no] = (merged_note, merged_spu)

    # zip 手术：只替换 sheet1.xml，其余条目原样复制（保留 cellimages / media）
    with zipfile.ZipFile(src) as z:
        names = z.namelist()
        sheet_name = "xl/worksheets/sheet1.xml"
        if sheet_name not in names:
            cands = [n for n in names if re.match(r"xl/worksheets/sheet\d+\.xml$", n)]
            if not cands:
                sys.exit("找不到工作表 XML")
            sheet_name = cands[0]
        xml = z.read(sheet_name).decode("utf-8")
        xml = update_sheet_xml(xml, header_row, col_note, col_spu, rows_vals)
        with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zo:
            for item in z.infolist():
                data = xml.encode("utf-8") if item.filename == sheet_name else z.read(item.filename)
                zo.writestr(item, data)

    # 回读校验
    chk = openpyxl.load_workbook(str(out), data_only=True)
    cs = chk.active
    filled = sum(1 for r in rows_vals if cs.cell(r, col_spu).value)
    has_cellimg = "xl/cellimages.xml" in zipfile.ZipFile(out).namelist()
    print(f"回填完成：{out}")
    print(f"  备注列={col_letter(col_note)} SPU列={col_letter(col_spu)}；写入 {len(rows_vals)} 行（SPU 非空 {filled} 行）；cellimages={has_cellimg}")
    for r in sorted(rows_vals):
        print(f"  行{r}: {rows_vals[r][1]} | {rows_vals[r][0][:80]}…")

    # 2026-12-24 用户要求：上架完成后若原表有「成本」列，自动额外出一份「商家编码-成本」表（失败不影响主回填）
    try:
        import subprocess
        cost_script = Path(__file__).resolve().parent / "export-sku-cost.py"
        if cost_script.exists():
            subprocess.run([sys.executable, str(cost_script), str(src), "--cfg", str(cfg_path)], check=False, timeout=120)
    except Exception as e:
        print(f"（提示）成本对照表自动导出跳过：{e}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
