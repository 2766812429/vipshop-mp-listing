#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Export batch backfill summary (.xlsx) and 2-sheet SKU cost table (.xlsx) from one or more cfg/results JSONs."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

try:
    import openpyxl
except ImportError:
    raise SystemExit("需要 openpyxl：py -3 -m pip install openpyxl")


def main() -> int:
    ap = argparse.ArgumentParser(description="Export backfill summary & SKU cost xlsx from multisize cfg + results")
    ap.add_argument("--cfg", required=True, help="Comma-separated cfg JSON path(s), e.g. cfg-a.json,cfg-b.json")
    ap.add_argument("--results", required=True, help="Comma-separated multisize-results.json path(s)")
    ap.add_argument("--jst", required=True, help="Path to jst.json")
    ap.add_argument("--out-dir", required=True, help="Output directory")
    ap.add_argument("--prefix", default="上架汇总", help="Output filename prefix")
    args = ap.parse_args()

    workers = []
    for p in args.cfg.split(","):
        p = p.strip()
        if p:
            workers.extend(json.loads(Path(p).read_text(encoding="utf-8")).get("workers", []))

    results = {}
    for p in args.results.split(","):
        p = p.strip()
        if p and Path(p).exists():
            results.update(json.loads(Path(p).read_text(encoding="utf-8")))

    jst = {d["id"]: d for d in json.loads(Path(args.jst).read_text(encoding="utf-8"))}
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    # 1. 回填汇总表
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Sheet1"
    ws.append(["原行号", "批号", "外网链接", "资料编码", "保存ID", "状态", "SKU数", "唯品价", "成本", "备注"])
    for w in workers:
        pid = w["name"]
        d = jst.get(pid, {})
        r = results.get(pid, {})
        ok = r.get("ok", False)
        real_skus = [s for s in w.get("skus", []) if "缺货占位" not in s.get("code", "")]
        placeholders = len(w.get("skus", [])) - len(real_skus)
        note = f"品牌:{w.get('brand','')}"
        if placeholders:
            note += f"；含{placeholders}个缺码inv=0占位"
        ws.append([
            d.get("row", ""), pid, d.get("url", ""), w.get("osn", ""),
            str(r.get("id", "")), "OK" if ok else "FAIL",
            len(real_skus), d.get("vps", ""), d.get("cost", ""), note,
        ])
    p_bf = out_dir / f"{args.prefix}_已上架回填.xlsx"
    wb.save(p_bf)
    print(f"Wrote {p_bf}")

    # 2. 商家编码成本表
    wb_cost = openpyxl.Workbook()
    ws1 = wb_cost.active
    ws1.title = "Sheet1"
    ws1.append(["商家编码", "成本"])

    ws2 = wb_cost.create_sheet("成本明细参考")
    ws2.append(["款号", "ID", "商家编码", "颜色", "尺码", "唯品价", "成本", "库存", "备注"])

    count = 0
    for w in workers:
        pid = w["name"]
        cost = jst.get(pid, {}).get("cost", "")
        for s in w.get("skus", []):
            code = s.get("code", "")
            if "缺货占位" in code:
                continue
            ws1.append([code, cost])
            ws2.append([w.get("osn", ""), pid, code, s.get("colorAlias", ""), s.get("sizeAlias", ""), s.get("vps", ""), cost, s.get("inv", ""), ""])
            count += 1
    p_cost = out_dir / f"{args.prefix}_商家编码成本.xlsx"
    wb_cost.save(p_cost)
    print(f"Wrote {p_cost} ({count} real SKUs)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
