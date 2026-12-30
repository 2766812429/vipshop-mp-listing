#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""工厂信息查询（vipshop-mp-listing 技能配套）

数据源：references/factory-info.json（来自「工厂信息汇总.xlsx」，2026-12-22）
字段：key 工厂简称 / aliases 别名 / org 生产/经销/进口厂家 / addr 厂家地址 / standard 执行标准
      / standardOptions 多条标准候选 / license 工业产品生产许可证编号 / incomplete 名称不完整
      / warn 需人工核对 / note 来源与规范化说明

用法：
  py -3 lookup-factory.py 初和                 # 打印该厂家的厂家/地址/执行标准/证号
  py -3 lookup-factory.py 艾克思 --json        # JSON 输出（供脚本调用）
  py -3 lookup-factory.py 初和 --field org     # 只取一个字段（org/addr/standard/license）
  py -3 lookup-factory.py --list               # 列出全部工厂简称
  py -3 lookup-factory.py --list --json        # 全部条目 JSON

匹配规则：按 简称/别名/公司全称 归一化后（去空格、括号、标点、全半角）做精确 → 包含 匹配；
「艾克思/艾可思」「三丽鸥家访/嘉乐星」「卓茂日用/初和」等别名均已收录。
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

DATA_FILE = Path(__file__).resolve().parent.parent / "references" / "factory-info.json"


def normalize(s: str) -> str:
    s = (s or "").strip().lower()
    s = s.replace("（", "(").replace("）", ")").replace("　", " ")
    s = re.sub(r"[\s\-_/\\、,，;；:：()（）\[\]【】\"'“”‘’]+", "", s)
    return s


def load_factories(path: Path | str | None = None) -> list[dict]:
    p = Path(path) if path else DATA_FILE
    data = json.loads(p.read_text(encoding="utf-8"))
    return data.get("factories", [])


def _score(entry: dict, q: str) -> int:
    names = [entry.get("key", "")] + list(entry.get("aliases") or []) + [entry.get("org", "")]
    best = 0
    for i, n in enumerate(names):
        nn = normalize(n)
        if not nn or not q:
            continue
        if nn == q:
            best = max(best, 100 - i)          # 简称 > 别名 > 公司全称
        elif q in nn:
            best = max(best, 80 - i)
        elif len(nn) >= 2 and nn in q:
            best = max(best, 70 - i)
    return best


def find_factories(query: str, factories: list[dict] | None = None) -> list[dict]:
    """返回所有命中的候选（按得分降序）；命中 ≥2 个不同厂家视为有歧义，调用方应确认"""
    q = normalize(query)
    if not q:
        return []
    fs = factories if factories is not None else load_factories()
    scored = [(_score(e, q), e) for e in fs]
    scored = [(s, e) for s, e in scored if s > 0]
    scored.sort(key=lambda x: -x[0])
    return [e for _, e in scored]


def find_factory(query: str, factories: list[dict] | None = None) -> dict | None:
    """按 简称/别名/公司全称 模糊匹配，返回最佳条目（无命中返回 None）"""
    hits = find_factories(query, factories)
    return hits[0] if hits else None


def describe(entry: dict) -> str:
    lines = [f"工厂简称：{entry.get('key', '')}" + (f"（别名：{'、'.join(entry['aliases'])}）" if entry.get("aliases") else "")]
    lines.append(f"生产/经销/进口厂家：{entry.get('org', '') or '（缺失）'}")
    lines.append(f"厂家地址：{entry.get('addr', '') or '（缺失）'}")
    if entry.get("standardOptions"):
        lines.append("执行标准（候选）：" + " ｜ ".join(entry["standardOptions"]))
    else:
        lines.append(f"执行标准：{entry.get('standard', '') or '（缺失）'}")
    if entry.get("license"):
        lines.append(f"工业产品生产许可证编号：{entry['license']}")
    if entry.get("incomplete"):
        lines.append("⚠ 厂家名称不完整，不可直接预填")
    if entry.get("warn"):
        lines.append(f"⚠ 待核对：{entry['warn']}")
    if entry.get("note"):
        lines.append(f"备注：{entry['note']}")
    return "\n".join(lines)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="工厂信息查询（references/factory-info.json）")
    ap.add_argument("query", nargs="*", help="工厂简称 / 别名 / 公司全称（可多个）")
    ap.add_argument("--json", action="store_true", help="JSON 输出")
    ap.add_argument("--list", action="store_true", help="列出全部工厂")
    ap.add_argument("--field", choices=["key", "org", "addr", "standard", "license"], help="只输出指定字段")
    ap.add_argument("--file", help="自定义 factory-info.json 路径")
    a = ap.parse_args(argv)
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    fs = load_factories(a.file)

    if a.list:
        if a.json:
            print(json.dumps(fs, ensure_ascii=False, indent=2))
        else:
            for e in fs:
                print(f"{e.get('key', ''):<10} {e.get('org', ''):<24} {e.get('standard', '')[:48]}")
        return 0
    if not a.query:
        ap.print_help()
        return 2

    out = []
    for q in a.query:
        e = find_factory(q, fs)
        out.append({"query": q, "hit": bool(e), "entry": e})
    if a.json:
        print(json.dumps(out if len(out) > 1 else out[0], ensure_ascii=False, indent=2))
        return 0
    for o in out:
        if not o["hit"]:
            print(f"[{o['query']}] 未命中工厂信息库 → 必须向用户确认厂家/地址/执行标准，禁止编造")
            continue
        e = o["entry"]
        if a.field:
            print(e.get(a.field, ""))
        else:
            print(f"== {o['query']} ==")
            print(describe(e))
    return 0 if all(o["hit"] for o in out) else 1


if __name__ == "__main__":
    sys.exit(main())
