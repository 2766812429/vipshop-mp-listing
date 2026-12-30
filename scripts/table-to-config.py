#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""表格 → 配置生成器（vipshop-mp-listing 技能配套）

输入：一张唯品会上架表 .xlsx（WPS 的 DISPIMG 单元格图 / 浮动图都支持；列名按常见写法自动识别）
输出（全部写到 --out 工作目录下）：
  work/table-images/rowNN.jpg        表格嵌图/浮动图按行导出（JPG，可直接给淘宝以图搜图用）
  product-images/<P01..>/main|sku|detail/   每块建目录、表格图落位（sku-01.. 按行序；main-01=首行图）
  product-images/<P01..>/prepared/   跑 vip-image-prep.py 生成预处理图（--no-prep 可跳过）
  relist-cfg.json                    生成的配置骨架（TODO 处由人/AI 补；--keep 保留已有已填值）
  image-hunt-cfg.json                图搜配置（tableImage + hint）
  relist-run.json / relist-pool.json （不存在时初始化；已有则不动）
  work/table-to-config-report.md     每块的 TODO 清单与图片统计

设计分层（不同类目互不影响）：
  1) 本脚本只做「与类目无关」的事：读表 / 分组 / 导图 / 价格库存派生 / 目录与清单 / 调预处理。
  2) 类目属性来自 references/category-templates/*.json：按三级类目精确匹配，命中就把该类目的
     固定属性（checks / selectsClass / customs / afterSale / texts 默认值）预填；需要按款判断的项
     留成 _todo 提示。没匹配到模板 → 只留 TODO，提示先跑 probe-attrs.mjs 探测再沉淀模板。

用法：
  py -3 table-to-config.py "G:/path/1219优奇(1).xlsx" --out "G:/path/工作目录"
  可选参数：
    --prefix P          块命名前缀，默认 P → P01、P02…
    --only P01,P03      只生成这些块
    --map mycols.json   自定义列名映射 {"code":"商家编码","price":"唯品价",...}
    --fresh             不保留 relist-cfg.json 里已有的值（默认会保留已填字段）
    --no-images         不重建 product-images（只更新配置）
    --no-prep           不跑 vip-image-prep.py
    --pool 2            写 relist-pool.json {"concurrency": N}
    --run-all           重写 relist-run.json 为全部块
    --no-merge          忽略已有 relist-cfg.json（完全重写）
    --store 店名        写 relist-store.json（表格有唯一店铺列时自动写），one-shot 开工前自动核对/切回店铺
"""
from __future__ import annotations

import argparse
import copy
import json
import os
import re
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

try:
    from PIL import Image
except ImportError:  # pragma: no cover
    sys.exit("需要 Pillow：py -3 -m pip install pillow")
try:
    import openpyxl
except ImportError:  # pragma: no cover
    sys.exit("需要 openpyxl：py -3 -m pip install openpyxl")

SCRIPT_DIR = Path(__file__).resolve().parent
SKILL_DIR = SCRIPT_DIR.parent
TPL_DIR = SKILL_DIR / "references" / "category-templates"
PREP_SCRIPT = SCRIPT_DIR / "vip-image-prep.py"
FACTORY_FILE = SKILL_DIR / "references" / "factory-info.json"


def _load_lookup_factory():
    """动态加载 scripts/lookup-factory.py（文件名带连字符，不能直接 import）"""
    try:
        import importlib.util
        spec = importlib.util.spec_from_file_location("lookup_factory", SCRIPT_DIR / "lookup-factory.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod
    except Exception:
        return None


def lookup_factory(query, cache={}):
    """按工厂简称/别名/公司全称查 references/factory-info.json；未命中返回 None"""
    if not query:
        return None
    mod = cache.get("mod")
    if mod is None:
        mod = _load_lookup_factory()
        cache["mod"] = mod
    if mod is None:
        return None
    try:
        return mod.find_factory(str(query))
    except Exception:
        return None


def std_text_key(tpl):
    """该类目模板里「执行标准」对应的输入框 placeholder 键；该类目无此项返回 None
    塑料杯模板为「执行标准-旧」，手办/暖手宝/手表为「执行标准」，休闲玩具/箱包无此字段。"""
    if not tpl:
        return None
    d = tpl.get("defaults") or {}
    need = tpl.get("need") or {}
    customs = need.get("customs") or []
    if "执行标准" in (d.get("texts") or {}) or any(c.get("key") == "texts.执行标准" for c in customs):
        return "执行标准"
    if any("执行标准-旧" in (kv or {}) for kv in (d.get("orgTexts") or {}).values()):
        return "执行标准-旧"
    return None

MAX_DETAIL = 18
MAX_MAIN_EXTRA = 5

COLS = {
    "brand": ["品牌"],
    "link": ["外网连接", "外链"],
    "cat1": ["一级类目"],
    "cat2": ["二级类目"],
    "cat3": ["三级类目"],
    "cat": ["类目", "商品类目"],
    "image": ["图片", "商品图片"],
    "code": ["商家编码", "编码", "商家SKU", "商家sku", "SKU"],
    "price": ["唯品价", "售价", "价格", "售卖价"],
    "org": ["工厂名称", "生产厂家", "厂家名称", "厂家", "生产/经销/进口厂家"],
    "addr": ["工厂地址", "厂家地址"],
    "inv": ["库存", "现货数", "库存数"],
    "osn": ["款号", "商家款号"],
    "title": ["商品标题", "标题", "商品名称"],
    "color": ["颜色", "颜色名称"],
    "size": ["尺码", "规格名称", "规格"],
    "cost": ["成本", "成本价"],
}
REQUIRED = ("code", "price")
COLOR_RE = re.compile(
    r"(米白|卡其|咖啡|透明|花色|彩色|拼色|黑色|白色|粉色|粉红|红色|蓝色|绿色|紫色|黄色|橙色|灰色|棕色|玫红|浅蓝|深蓝|浅粉|藏青|黑|白|粉|红|蓝|绿|紫|黄|橙|灰)"
)


def log(*a):
    print(*a)


def fmt_num(v):
    """数字规范化：119.0 -> 119，185.90 -> 185.9"""
    if v is None:
        return ""
    if isinstance(v, bool):
        return ""
    if isinstance(v, (int, float)):
        s = ("%.2f" % float(v)).rstrip("0").rstrip(".")
        return s
    s = str(v).strip()
    return s


def fmt2(v):
    return ("%.2f" % (float(v) * 2)).rstrip("0").rstrip(".")


# ---------------------------------------------------------------- 图片导出
def _norm_sheet_target(arc):
    arc = arc.replace("\\", "/")
    if arc.startswith("/"):
        arc = arc.lstrip("/")
    if not arc.startswith("xl/"):
        arc = "xl/" + arc
    return arc


def _resolve(base_dir, target):
    t = target.replace("\\", "/")
    if t.startswith("/"):
        return t.lstrip("/")
    return os.path.normpath(os.path.join(base_dir, t)).replace("\\", "/")


def export_table_images(xlsx: Path, out_dir: Path) -> dict:
    """导出每行对应的表格图 → out_dir/rowNN.jpg；返回 {行号: 文件路径}"""
    out_dir.mkdir(parents=True, exist_ok=True)
    z = zipfile.ZipFile(xlsx)
    names = set(z.namelist())

    # 1) 单元格 DISPIMG（cellimages.xml）
    id2media = {}
    if "xl/cellimages.xml" in names:
        ci = z.read("xl/cellimages.xml").decode("utf-8", "ignore")
        rels = z.read("xl/_rels/cellimages.xml.rels").decode("utf-8", "ignore") if "xl/_rels/cellimages.xml.rels" in names else ""
        relmap = dict(re.findall(r'Id="([^"]+)"[^>]*Target="([^"]+)"', rels))
        for pic in re.findall(r"<(?:xdr:)?pic[ >].*?</(?:xdr:)?pic>", ci, re.S):
            m1 = re.search(r'name="([^"]+)"', pic)
            m2 = re.search(r'r:embed="([^"]+)"', pic)
            if m1 and m2 and m2.group(1) in relmap:
                id2media[m1.group(1)] = _norm_sheet_target(relmap[m2.group(1)])

    row_media = {}  # 行号 -> zip 内路径
    wb_f = openpyxl.load_workbook(str(xlsx), data_only=False)
    ws_f = wb_f.active
    for row in ws_f.iter_rows():
        for cell in row:
            v = cell.value
            if isinstance(v, str) and "DISPIMG" in v:
                m = re.search(r'DISPIMG\(\s*"([^"]+)"', v)
                if m and m.group(1) in id2media:
                    row_media[cell.row] = id2media[m.group(1)]
    wb_f.close()

    # 2) 浮动图（drawings）
    for n in sorted(x for x in names if re.match(r"xl/drawings/drawing\d+\.xml$", x)):
        reln = n.replace("drawings/", "drawings/_rels/") + ".rels"
        relmap = {}
        if reln in names:
            rels = z.read(reln).decode("utf-8", "ignore")
            relmap = dict(re.findall(r'Id="([^"]+)"[^>]*Target="([^"]+)"', rels))
        dxml = z.read(n).decode("utf-8", "ignore")
        for m in re.finditer(r"<(?:xdr:)?(oneCellAnchor|twoCellAnchor)[^>]*>(.*?)</(?:xdr:)?\1>", dxml, re.S):
            blk = m.group(2)
            fr = re.search(r"<(?:xdr:)?from>(.*?)</(?:xdr:)?from>", blk, re.S)
            if not fr:
                continue
            rm = re.search(r"<(?:xdr:)?row>(\d+)</(?:xdr:)?row>", fr.group(1))
            em = re.search(r'r:embed="([^"]+)"', blk)
            if rm and em and em.group(1) in relmap:
                row = int(rm.group(1)) + 1
                if row not in row_media:
                    row_media[row] = _resolve("xl/drawings", relmap[em.group(1)])

    # 3) 导出成 JPG
    out = {}
    for row in sorted(row_media):
        arc = row_media[row]
        if arc not in names:
            log("WARN 行%d 图片在 zip 内找不到：%s" % (row, arc))
            continue
        fp = out_dir / ("row%02d.jpg" % row)
        try:
            with z.open(arc) as f:
                im = Image.open(f)
                im.load()
                if im.mode in ("RGBA", "LA", "P"):
                    im = im.convert("RGBA")
                    bg = Image.new("RGB", im.size, (255, 255, 255))
                    bg.paste(im, mask=im.split()[3])
                    im = bg
                else:
                    im = im.convert("RGB")
                im.save(fp, "JPEG", quality=92)
            out[row] = str(fp).replace("\\", "/")
        except Exception as e:  # 损坏的图片跳过
            log("WARN 行%d 图片导出失败：%s" % (row, e))
    return out


# ---------------------------------------------------------------- 读表
def norm_hdr(v):
    return re.sub(r"[\s\n\r]+", "", str(v or ""))


def find_col(headers, aliases):
    for a in aliases:
        if a in headers:
            return headers.index(a)
    for i, h in enumerate(headers):
        if h and any(a in h for a in aliases if len(a) >= 2):
            return i
    return None


def read_table(xlsx: Path, col_override: dict | None = None, *, diagnostics=None):
    wb = openpyxl.load_workbook(str(xlsx), data_only=True)
    ws = wb.active
    max_row, max_col = ws.max_row, ws.max_column
    header_row, headers = None, None
    for r in range(1, min(max_row, 12) + 1):
        hs = [norm_hdr(ws.cell(r, c).value) for c in range(1, max_col + 1)]
        if any(k in hs for k in ("商家编码", "编码", "唯品价", "图片", "商品标题")):
            header_row, headers = r, hs
            break
    if header_row is None:
        raise SystemExit("找不到表头行（前 12 行里没有 商家编码/唯品价/图片 之类列名）")
    colmap = {}
    for key, aliases in COLS.items():
        if col_override and key in col_override:
            name = norm_hdr(col_override[key])
            colmap[key] = headers.index(name) if name in headers else None
        else:
            colmap[key] = find_col(headers, aliases)
    for k in REQUIRED:
        if colmap.get(k) is None:
            raise SystemExit("缺必需列：%s（可用 --map 指定列名）" % k)

    # 2026-12-28：同名重复表头（如利润测算表有两个「唯品价」，H列空白、M列才是真实价格）
    # 在精确同名候选列中选数据行非空最多的列；显式 --map 指定的列不覆盖。
    for key, aliases in COLS.items():
        if col_override and key in col_override:
            continue
        exact_idxs = [i for i, h in enumerate(headers) if h in aliases]
        if len(exact_idxs) > 1:
            def _non_empty_cnt(ci):
                return sum(1 for rr in range(header_row + 1, min(max_row, header_row + 120) + 1) if ws.cell(rr, ci + 1).value not in (None, ""))
            best_idx = max(exact_idxs, key=_non_empty_cnt)
            if _non_empty_cnt(best_idx) > 0:
                colmap[key] = best_idx

    from decimal import Decimal, InvalidOperation
    from openpyxl.utils import get_column_letter

    price_header = (
        norm_hdr(col_override["price"]) if col_override and "price" in col_override
        else next((alias for alias in COLS["price"] if alias in headers), None)
    )
    price_columns = [i for i, h in enumerate(headers) if h == price_header] or [colmap["price"]]
    price_rows = {}
    price_errors = []
    for r in range(header_row + 1, max_row + 1):
        if [norm_hdr(ws.cell(r,c).value) for c in range(1,max_col+1)] == headers:
            continue
        values = {}
        for c in price_columns:
            raw = ws.cell(r,c+1).value
            if raw is None or str(raw).strip() == "":
                continue
            try:
                value = Decimal(str(raw).strip())
                if not value.is_finite() or value <= 0:
                    raise InvalidOperation()
                values[get_column_letter(c+1)] = value
            except InvalidOperation:
                price_errors.append({"row":r,"type":"invalid_price","column":get_column_letter(c+1),"value":str(raw)})
        if len(set(values.values())) > 1:
            price_errors.append({"row":r,"type":"price_conflict","values":{k:str(v) for k,v in values.items()}})
        elif values:
            price_rows[r] = str(next(iter(values.values())))
    if diagnostics is not None:
        diagnostics.update(priceColumns=[get_column_letter(c+1) for c in price_columns],
                           priceErrors=price_errors)
    elif price_errors:
        raise SystemExit("价格列有冲突或无效值：" + json.dumps(price_errors,ensure_ascii=False))

    def cell(r, key):
        if key == "price":
            return price_rows.get(r)
        c = colmap.get(key)
        if c is None:
            return None
        v = ws.cell(r, c + 1).value
        if isinstance(v, str):
            v = v.strip()
        return v

    # 可选的店铺列（表头含 店铺/店名）：只用于报告提示，生成器不改配置（上架前仍要 H.getStore 核对）
    store_col = None
    for i, h in enumerate(headers):
        if "店铺" in h or "店名" in h:
            store_col = i
            break

    blocks, cur = [], []
    for r in range(header_row + 1, max_row + 1):
        # Some supplier sheets repeat the column header before each product
        # block. Treat those rows as separators instead of SKU data.
        row_headers = [norm_hdr(ws.cell(r, c).value) for c in range(1, max_col + 1)]
        if row_headers == headers or (
            row_headers[: len(headers)] == headers
            and any(h in row_headers for h in ("商家编码", "唯品价", "图片"))
        ):
            if cur:
                blocks.append(cur)
                cur = []
            continue
        vals = {k: cell(r, k) for k in COLS if k not in ("image", "cat")}
        cvals = [fmt_num(v) for v in vals.values() if v not in (None, "")]
        cat_txt = ""
        if colmap.get("cat") is not None:
            cat_txt = str(cell(r, "cat") or "").strip()
        if not cvals and not cat_txt:
            if cur:
                blocks.append(cur)
                cur = []
            continue
        cur.append((r, vals, cat_txt))
    if cur:
        blocks.append(cur)
    stores = []
    if store_col is not None:
        for r in range(header_row + 1, max_row + 1):
            v = ws.cell(r, store_col + 1).value
            if v not in (None, "") and norm_hdr(v)!=headers[store_col]:
                v = str(v).strip()
                if v and v not in stores:
                    stores.append(v)
    return blocks, header_row, stores


# ---------------------------------------------------------------- 模板
def load_templates():
    tpls = []
    if TPL_DIR.is_dir():
        for f in sorted(TPL_DIR.glob("*.json")):
            try:
                t = json.loads(f.read_text(encoding="utf-8"))
                t["_file"] = f.name
                tpls.append(t)
            except Exception as e:
                log("WARN 模板读取失败 %s: %s" % (f.name, e))
    return tpls


def match_template(tpls, cat):
    key = "/".join(cat)
    for t in tpls:
        m = t.get("match", {})
        cats = ["/".join(x) for x in m.get("cat", [])]
        if key in cats or (cat and cat[2] in (m.get("cat3") or [])):
            return t
    return None


# ---------------------------------------------------------------- worker 组装
def clean_size_alias_for_table(raw) -> str:
    s = str(raw or "").strip()
    s = re.sub(r"【[^】]*(?:适合|含标|防伪|被芯|包装|备注)[^】]*】", "", s)
    s = re.sub(r"（[^）]*(?:含标|防伪|包装|备注)[^）]*）", "", s)
    return re.sub(r"\s+", " ", s).strip()


def size_btn_for_alias(alias: str) -> str:
    if re.search(r"0[.\.]9\s*m", alias):
        return "11803"
    if re.search(r"1[.\.]2\s*m", alias):
        return "11805"
    if re.search(r"1[.\.]5\s*m", alias):
        return "11807"
    if re.search(r"1[.\.]8\s*m", alias):
        return "11808"
    return "9246"


def block_cat(block):
    """从块里取三级类目：优先 一级/二级/三级类目三列，否则用单列「类目」按 / 或 > 拆"""
    for _, v, cat_txt in block:
        if v.get("cat1") or v.get("cat2") or v.get("cat3"):
            return [fmt_num(v.get("cat1")), fmt_num(v.get("cat2")), fmt_num(v.get("cat3"))]
        ct = cat_txt or ""
        if ct:
            parts = [p.strip() for p in re.split(r"[/>]", ct) if p.strip()]
            if parts:
                return (parts + ["", "", ""])[:3]
    return None


def build_worker(name, block, cat, tpl, args, table_imgs):
    rows = [r for r, _, _ in block]
    codes = [fmt_num(v.get("code")) for _, v, _ in block]
    prices = [fmt_num(v.get("price")) for _, v, _ in block]
    invs = [fmt_num(v.get("inv")) for _, v, _ in block if v.get("inv") not in (None, "")]
    inv = invs[0] if invs and len(set(invs)) == 1 else "100"
    cat = list(cat or []) + ["", "", ""]
    cat = cat[:3]

    brand = ""
    org, addr = "", ""
    for _, v, _ in block:
        if not brand and v.get("brand"):
            brand = fmt_num(v.get("brand"))
        if not org and v.get("org"):
            org = fmt_num(v.get("org"))
        if not addr and v.get("addr"):
            addr = fmt_num(v.get("addr"))

    todo = []
    w = {"name": name, "cat": cat or ["TODO", "TODO", "TODO"], "brand": brand, "title": "TODO", "osn": "TODO"}
    tpl_d = (tpl or {}).get("defaults", {})
    if tpl_d.get("sub"):
        w["sub"] = tpl_d["sub"]
    w["area"] = tpl_d.get("area", "中国大陆")
    size_raw_list = [v.get("size") for _, v, _ in block if v.get("size") not in (None, "")]
    if tpl_d.get("size"):
        w["size"] = tpl_d["size"]

    if not brand:
        if tpl_d.get("brand"):
            w["brand"] = tpl_d["brand"]
        else:
            w["brand"] = "TODO"

    # 2026-12-22 上架6 复盘：异款混放 / 残行提示（只告警不改分组；确认后手动拆 SPU / 忽略残行）
    _orgs = []
    for _, v, _ in block:
        o = fmt_num(v.get("org"))
        if o and o not in _orgs:
            _orgs.append(o)
    _pref = []
    for c in codes:
        if not c:
            continue
        for tok in re.findall(r"[A-Za-z0-9]+", c):
            t = tok.lower()
            if any(ch.isdigit() for ch in t):
                if len(t) > 4 and t[-1].isalpha() and t[-2].isdigit():
                    t = t[:-1]   # 去掉颜色尾字母：10607J -> 10607
                if t not in _pref:
                    _pref.append(t)
                break
    if len(_orgs) > 1 or len(_pref) > 1:
        todo.append("疑似异款混放：块内厂家 %s、款号前缀 %s → 不同款请拆成多个 SPU（参考 work/table-sheet.jpg）" % (" / ".join(_orgs) or "-", " / ".join(_pref) or "-"))
    residual = [r for r, v, _ in block if not fmt_num(v.get("code")) and v.get("size") in (None, "") and r not in table_imgs]
    if residual:
        todo.append("残行（无商家编码/无表格图）：行 %s → 确认是否按空行忽略（勿生成 SKU）" % ",".join(str(x) for x in residual))

    texts = dict(tpl_d.get("texts") or {})
    # 模板按厂家预填（如塑料杯：联众/艾可思的执行标准来自店铺属性模板）→ 减少手工填
    if org:
        for key, kv in (tpl_d.get("orgTexts") or {}).items():
            if key and key in org:
                texts.update(kv or {})
    # 工厂信息库（references/factory-info.json）：按表内厂家/地址匹配 → 自动补 厂家/地址/执行标准/许可证号
    fac, fac_amb = None, []
    q = org or addr
    if q:
        mod = _load_lookup_factory()
        if mod is not None:
            try:
                hits = mod.find_factories(q)
            except Exception:
                hits = []
            if hits:
                fac = hits[0]
                # 命中多个不同公司（如「联众」既可能是联众儿童用品，也可能是联众水杯）→ 视为有歧义不预填
                if len({h.get("org", "") for h in hits[:3]}) > 1:
                    fac_amb = hits[:3]
    fac_used = {}
    if fac_amb:
        todo.append("工厂名「%s」在工厂信息库匹配到多个厂家（%s）→ 请确认用哪家" % (
            q, " / ".join("%s:%s" % (h.get("key", ""), h.get("org", "")) for h in fac_amb)))
    elif fac:
        fac_used = {"key": fac.get("key", ""), "source": "references/factory-info.json"}
        if fac.get("org") and not fac.get("incomplete"):
            # 表内厂家列常写简称（如「初和」），页面要公司全称 → 以工厂信息库全称为准
            if org != fac["org"]:
                fac_used["org_alias"] = org
            org = fac["org"]
            fac_used["org"] = org
        if not addr and fac.get("addr"):
            addr = fac["addr"]
            fac_used["addr"] = addr
        std_key = std_text_key(tpl)
        if std_key and fac.get("standard"):
            # 工厂信息库优先于模板通用默认值（模板默认多为通用标准，工厂资料更准）
            texts[std_key] = fac["standard"]
            fac_used[std_key] = fac["standard"]
        elif std_key and fac.get("standardOptions"):
            if not texts.get(std_key):
                todo.append("执行标准多选一（工厂信息库·%s）：%s → 按品类选一条填 texts.%s" % (
                    fac.get("key", ""), " / ".join(fac["standardOptions"]), std_key))
            else:
                fac_used["note2"] = "表内多条执行标准（%s），已暂用模板默认 %s，按实际品类核对" % (
                    " / ".join(fac["standardOptions"]), texts[std_key])
        if fac.get("license") and any(c.get("key") == "texts.工业产品生产许可证编号" for c in (tpl.get("need", {}).get("customs") or [])):
            if not texts.get("工业产品生产许可证编号"):
                texts["工业产品生产许可证编号"] = fac["license"]
                fac_used["工业产品生产许可证编号"] = fac["license"]
        if fac.get("warn"):
            todo.append("工厂资料待核对（%s）：%s" % (fac.get("key", ""), fac["warn"]))
        if fac.get("note"):
            fac_used["note"] = fac["note"]
        if fac_used:
            w["_factory"] = fac_used
    elif org:
        todo.append("工厂信息库未收录「%s」→ 厂家/地址/执行标准以表内原值为准，缺失或与模板默认不同须问用户（禁止编造）；确认后可补进 references/factory-info.json" % org)
    if org and fac and fac.get("incomplete"):
        todo.append("texts 补 生产/经销/进口厂家（工厂信息库登记的名称「%s」不完整，须向用户确认全称）" % org)
    elif org:
        texts["生产/经销/进口厂家"] = org
    else:
        todo.append("texts 补 生产/经销/进口厂家")
    if addr:
        texts["厂家地址"] = addr
    else:
        todo.append("texts 补 厂家地址")
    if texts:
        w["texts"] = texts
    if tpl_d.get("checks"):
        w["checks"] = copy.deepcopy(tpl_d["checks"])
    if tpl_d.get("selectsClass"):
        w["selectsClass"] = copy.deepcopy(tpl_d["selectsClass"])
    if tpl_d.get("customs"):
        w["customs"] = copy.deepcopy(tpl_d["customs"])
    if tpl_d.get("afterSale"):
        w["afterSale"] = copy.deepcopy(tpl_d["afterSale"])

    # 通用 TODO
    todo.append("title：起 30 字内标题（不含品牌词/颜色词）")
    todo.append("osn：款号（从商家编码/款号列提取，如 DB96633）")
    if not w.get("sub"):
        todo.append("sub：副标题 ≤10 字（选填，如 儿童相机 礼物）")
    todo.append("colors：按款填颜色（标准色写页面颜色ID；同色多SKU/重复色改别名模式 skus[{code,alias,vps}]+colors）")
    color_hints = []
    for i, (r, v, _) in enumerate(block):
        txt = " ".join(str(x) for x in (v.get("code"), v.get("color")) if x)
        m = COLOR_RE.search(txt)
        color_hints.append(m.group(1) if m else "")
    if any(color_hints):
        todo.append("颜色线索（从编码/颜色列识别）：" + "、".join(
            "sku-%02d→%s" % (i + 1, c) for i, c in enumerate(color_hints) if c))

    if tpl is None:
        todo.append("未匹配类目模板（%s）→ 先跑 probe-attrs.mjs 探测该三级类目属性，再在 references/category-templates/ 新增模板" % ("/".join(cat) or "空"))
    else:
        w["_template"] = tpl.get("id")
        need = tpl.get("need") or {}
        def _num(x):
            try:
                return int(x)
            except Exception:
                return x
        filled_checks = {(_num(a), _num(v)) for a, v in (w.get("checks") or [])}
        filled_cls = set((w.get("selectsClass") or {}).keys())
        filled_texts = w.get("texts") or {}
        # 只提示模板 defaults 还没预填的项（已预填的不再列 TODO，避免重复人工核对）
        for it in need.get("checks", []):
            attr = it.get("attr")
            if any(a == attr for a, _ in filled_checks):
                continue
            opts = " / ".join("%s:%s" % (k, v) for k, v in (it.get("options") or {}).items())
            todo.append("checks 补 [%s, %s]（%s）" % (attr, opts, it.get("label", "")))
        # Templates historically used a mapping here, while newer templates
        # describe each required select as a list item with ``class`` and
        # ``options``. Normalize both shapes before generating TODOs.
        selects_need = need.get("selectsClass") or {}
        if isinstance(selects_need, list):
            selects_need = {
                str(item.get("class")): item
                for item in selects_need
                if isinstance(item, dict) and item.get("class")
            }
        for cls, defn in selects_need.items():
            if cls in filled_cls:
                continue
            opts = " / ".join(defn.get("options") or [])
            todo.append("selectsClass 补 %s（%s：%s）" % (cls, defn.get("label", ""), opts))
        for it in need.get("customs", []):
            key = str(it.get("key") or "")
            if key.startswith("texts.") and filled_texts.get(key[6:]):
                continue
            todo.append("customs 补 %s（%s：%s）" % (key, it.get("label", ""), " / ".join(it.get("examples") or [])))
        todo.extend(tpl.get("todo") or [])

    # SKU / 价格
    uniq_prices = []
    for p in prices:
        if p and p not in uniq_prices:
            uniq_prices.append(p)
    if len(size_raw_list) > 1:
        # 2026-12-28：多尺码规格行块（如家纺 12 个尺码续行）：生成 sizes 供 worker-multisize，不再只留 1 行误走一色一码
        clean_sz = [clean_size_alias_for_table(s) for s in size_raw_list]
        w["sizes"] = [{"btn": size_btn_for_alias(a), "alias": a} for a in clean_sz]
        w["_multisize"] = True
        first_vps = uniq_prices[0] if uniq_prices else "TODO"
        w["sku"] = {"mps": fmt2(first_vps) if first_vps != "TODO" else "TODO", "vps": first_vps, "inv": inv}
        todo.append("多尺码规格块（%d 行，rows=%s~%s）→ 请用 build-color-galleries.py 或按链接颜色生成 worker-multisize 的 colors/mainDir/detailDir/skus，本骨架 rows 已保留全部 %d 行，勿用 one-shot 单色单码直接跑" % (len(size_raw_list), rows[0], rows[-1], len(rows)))
    elif len(uniq_prices) <= 1:
        vps = uniq_prices[0] if uniq_prices else "TODO"
        w["sku"] = {"mps": fmt2(vps) if vps != "TODO" else "TODO", "vps": vps, "inv": inv}
    else:
        w["skus"] = [{"code": c, "alias": "TODO", "vps": p} for c, p in zip(codes, prices)]
        todo.append("多价格（%s）→ 已生成别名模式 skus 骨架，补 alias（颜色+品类）；colors=[[alias,code]…]" % " / ".join(uniq_prices))

    todo = list(dict.fromkeys(todo))
    w["colorSkuFiles"] = ["sku-%02d.jpg" % (i + 1) for i in range(len(block))]
    w["displayFiles"] = []
    w["detailFiles"] = []
    w["rows"] = rows
    w["_todo"] = todo
    if any(color_hints):
        w["_colorHints"] = color_hints
    missing_img = [r for r in rows if r not in table_imgs]
    if missing_img and not w.get("_multisize"):
        w["_todo"].append("表格图缺失的行：%s（对应 sku-XX 需手动补图）" % ",".join(str(x) for x in missing_img))
    return w


# ---------------------------------------------------------------- 图片目录
def list_images(d: Path) -> dict:
    """列出 prepared（或原目录）里的展示图/详情图清单"""
    def listing(sub):
        pd = d / "prepared" / sub
        base = pd if pd.is_dir() and any(pd.glob("*.jpg")) else d / sub
        if not base.is_dir():
            return []
        return sorted("%s/%s" % (sub, p.name) for p in base.glob("*.jpg"))
    return {"displayFiles": listing("main"), "detailFiles": listing("detail")}


def run_prep(d: Path) -> tuple[int, str]:
    """跑 vip-image-prep.py 处理单个商品目录，返回 (rc, msg)"""
    try:
        r = subprocess.run([sys.executable, str(PREP_SCRIPT), str(d)], capture_output=True, text=True,
                           encoding="utf-8", errors="replace")
        msg = "" if r.returncode == 0 else ((r.stdout or "")[-200:] + (r.stderr or "")[-200:])
        return r.returncode, msg
    except Exception as e:
        return -1, str(e)


def build_images(outdir: Path, name: str, rows, table_imgs: dict, do_prep=False, fresh_prepared=False):
    d = outdir / "product-images" / name
    if fresh_prepared:
        shutil.rmtree(d / "prepared", ignore_errors=True)
    info = {"main": 0, "detail": 0, "prep_rc": None}
    for sub in ("main", "sku", "detail"):
        sd = d / sub
        sd.mkdir(parents=True, exist_ok=True)
        for f in sd.iterdir():
            if f.is_file():
                f.unlink()
    for i, r in enumerate(rows):
        src = table_imgs.get(r)
        if src and os.path.exists(src):
            shutil.copyfile(src, d / "sku" / ("sku-%02d.jpg" % (i + 1)))
    first = table_imgs.get(rows[0]) if rows else None
    if first and os.path.exists(first):
        shutil.copyfile(first, d / "main" / "main-01.jpg")
    nm = 1
    tbmain = d / "tb" / "main"
    if tbmain.is_dir():
        files = sorted(f for f in tbmain.iterdir() if f.suffix.lower() in (".jpg", ".jpeg"))
        for f in files[:MAX_MAIN_EXTRA]:
            nm += 1
            shutil.copyfile(f, d / "main" / ("main-%02d.jpg" % nm))
    nd = 0
    tbdet = d / "tb" / "detail"
    if tbdet.is_dir():
        # 可选：work/detail-exclude.json = {"P01":[1,4,7]} 或 {"P01":["detail-01.jpg"]}（1 起始序号/文件名）
        # 用于剔除详情图里的平台价格条/榜单/残条；不填则按过滤后的顺序取前 MAX_DETAIL 张
        excl = set()
        try:
            ex_path = outdir / "work" / "detail-exclude.json"
            if ex_path.exists():
                ex_all = json.loads(ex_path.read_text(encoding="utf-8"))
                for x in ex_all.get(name, []):
                    if isinstance(x, int):
                        excl.add(x)
                    elif isinstance(x, str):
                        mm = re.search(r"(\d+)", x)
                        if mm:
                            excl.add(int(mm.group(1)))
        except Exception:
            excl = set()
        files = [f for f in sorted(tbdet.iterdir()) if f.suffix.lower() in (".jpg", ".jpeg")]
        picked = [(i + 1, f) for i, f in enumerate(files) if (i + 1) not in excl and f.name not in excl]
        for _, f in picked[:MAX_DETAIL]:
            nd += 1
            shutil.copyfile(f, d / "detail" / ("detail-%02d.jpg" % nd))
    info["main"], info["detail"] = nm, nd
    if do_prep:
        rc, msg = run_prep(d)
        info["prep_rc"] = rc
        if rc != 0:
            info["prep_msg"] = msg
    info.update(list_images(d))
    return info


# ---------------------------------------------------------------- 合并已有
PRESERVE_KEYS = ("cat", "brand", "title", "osn", "sub", "area", "size", "checks", "selectsClass",
                 "selectsNth", "customs", "afterSale", "colors", "skus", "sku", "colorBtn",
                 "detailOnColorPanels", "useSpuImages", "skipTrans", "zoomShot")


def is_todo(v):
    return isinstance(v, str) and "TODO" in v


def merge_old(gen, old):
    """把旧配置里已填好的值保留到新生成的 worker 上；返回保留的 keys"""
    kept = []
    if not isinstance(old, dict):
        return kept
    for k in PRESERVE_KEYS:
        v = old.get(k)
        if v in (None, "", [], {}):
            continue
        if isinstance(v, str) and is_todo(v):
            continue
        if isinstance(v, list) and any(is_todo(x) for x in v if isinstance(x, str)):
            continue
        gen[k] = copy.deepcopy(v)
        kept.append(k)
    ot = old.get("texts")
    if isinstance(ot, dict) and ot:
        gt = dict(gen.get("texts") or {})
        for k, v in ot.items():
            if v not in (None, "") and not is_todo(v):
                gt[k] = v
        gen["texts"] = gt
        kept.append("texts")
    return kept


def derive_cache_key(w, block):
    """按款号/商家编码推导图搜缓存键：仓-10607J -> 10607，仓-hw8-凯蒂猫-2000毫安 -> hw8"""
    osn = fmt_num(w.get("osn"))
    if osn and "TODO" not in osn:
        k = re.sub(r"[^a-z0-9]", "", osn.lower())
        if k:
            return k
    for _, v, _ in block:
        code = str(v.get("code") or "")
        for tok in re.findall(r"[A-Za-z0-9]+", code):
            t = tok.lower()
            if any(ch.isdigit() for ch in t):
                if len(t) > 4 and t[-1].isalpha() and t[-2].isdigit():
                    t = t[:-1]   # 去掉颜色尾字母：10607J -> 10607
                return t
    return re.sub(r"[^a-z0-9]+", "-", str(w.get("name", "")).lower())


# ---------------------------------------------------------------- 主流程
def main():
    ap = argparse.ArgumentParser(description="唯品会上架表 → relist-cfg 骨架 + 图片目录")
    ap.add_argument("xlsx")
    ap.add_argument("--out", default=None, help="工作目录（默认=表格所在目录）")
    ap.add_argument("--prefix", default="P")
    ap.add_argument("--only", default="")
    ap.add_argument("--map", default="")
    ap.add_argument("--fresh", action="store_true")
    ap.add_argument("--no-merge", action="store_true")
    ap.add_argument("--no-images", action="store_true")
    ap.add_argument("--no-prep", action="store_true")
    ap.add_argument("--pool", type=int, default=0)
    ap.add_argument("--run-all", action="store_true")
    ap.add_argument("--store", default="", help="店铺名（写入 relist-store.json，上架前 one-shot 自动核对/切换）")
    ap.add_argument("--validate", action="store_true", help="生成完自动跑 validate-cfg.mjs 预检（配置未填完会有 ERR，正常）")
    args = ap.parse_args()

    xlsx = Path(args.xlsx).resolve()
    if not xlsx.exists():
        raise SystemExit("找不到表格：%s" % xlsx)
    outdir = Path(args.out).resolve() if args.out else xlsx.parent
    outdir.mkdir(parents=True, exist_ok=True)

    col_override = {}
    if args.map:
        col_override = json.loads(Path(args.map).read_text(encoding="utf-8"))

    # 1) 导图 + 全表缩略图拼图（开工 1 分钟避坑）
    table_imgs = export_table_images(xlsx, outdir / "work" / "table-images")
    log("导图：%d 行 → %s" % (len(table_imgs), outdir / "work" / "table-images"))
    sheet_path = outdir / "work" / "table-sheet.jpg"
    if table_imgs:
        try:
            from PIL import Image, ImageDraw
            files = sorted((outdir / "work" / "table-images").glob("row*.jpg"))
            if files:
                tw, th, cols = 220, 220, 5
                rows_n = (len(files) + cols - 1) // cols
                sheet = Image.new("RGB", (cols * tw, rows_n * (th + 24)), (255, 255, 255))
                draw = ImageDraw.Draw(sheet)
                for idx, fp in enumerate(files):
                    im = Image.open(fp).convert("RGB")
                    im.thumbnail((tw - 8, th - 8))
                    x = (idx % cols) * tw
                    y = (idx // cols) * (th + 24)
                    sheet.paste(im, (x + (tw - im.width) // 2, y + 22 + (th - im.height) // 2))
                    draw.text((x + 6, y + 4), fp.name, fill=(0, 0, 0))
                sheet.save(sheet_path, quality=90)
                log("拼图：%d 张 → %s（开工前请目视核对品牌/同款/缺图）" % (len(files), sheet_path))
        except Exception as e:
            log("WARN 生成拼图失败：%s" % e)

    # 2) 读表 + 空白分组
    blocks, header_row, stores = read_table(xlsx, col_override or None)
    log("读表：表头第 %d 行，数据块 %d 个（空行分隔），SKU 行 %d 个" % (header_row, len(blocks), sum(len(b) for b in blocks)))
    store_name = args.store.strip() or (stores[0] if len(stores) == 1 else "")
    if stores:
        log("店铺列：%s" % " / ".join(stores))
    if store_name:
        sp = outdir / "relist-store.json"
        if args.store.strip() or not sp.exists():
            sp.write_text(json.dumps({"store": store_name}, ensure_ascii=False), encoding="utf-8")
        log("店铺：%s（已写 relist-store.json → one-shot 开工前自动核对/切回）" % store_name)
    elif not (outdir / "relist-store.json").exists():
        log("WARN 没识别到店铺：可加 --store \"优奇玩具专营店\" 生成 relist-store.json，上架前自动核对店铺")

    tpls = load_templates()
    only = set(x.strip() for x in args.only.split(",") if x.strip())

    # 3) 组装 worker
    workers, meta = [], []
    for bi, block in enumerate(blocks):
        name = "%s%02d" % (args.prefix, bi + 1)
        if only and name not in only:
            continue
        tpl = None
        cat = block_cat(block)
        if cat:
            tpl = match_template(tpls, cat)
        w = build_worker(name, block, cat, tpl, args, table_imgs)
        workers.append(w)
        meta.append({"name": name, "tpl": tpl, "block": block})

    # 4) 图片目录 + 并行预处理（多款同时跑 vip-image-prep.py，不再一款一款等）
    prep_jobs = []
    for w, m in zip(workers, meta):
        if args.no_images:
            d = outdir / "product-images" / w["name"]
            info = {"main": 0, "detail": 0, "prep_rc": None}
            for sub in ("main", "detail"):
                pd = d / "prepared" / sub
                base = pd if pd.is_dir() and any(pd.glob("*.jpg")) else d / sub
                if base.is_dir():
                    info["displayFiles" if sub == "main" else "detailFiles"] = sorted(
                        "%s/%s" % (sub, p.name) for p in base.glob("*.jpg"))
            info.setdefault("displayFiles", [])
            info.setdefault("detailFiles", [])
        else:
            info = build_images(outdir, w["name"], w["rows"], table_imgs, do_prep=False, fresh_prepared=not args.no_prep)
            m["dir"] = outdir / "product-images" / w["name"]
            if not args.no_prep:
                prep_jobs.append(m)
        m["img"] = info
    if prep_jobs:
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=min(3, len(prep_jobs))) as ex:
            futs = {ex.submit(run_prep, m["dir"]): m for m in prep_jobs}
            for fut, m in futs.items():
                try:
                    rc, msg = fut.result()
                except Exception as e:
                    rc, msg = -1, str(e)
                m["img"]["prep_rc"] = rc
                if rc != 0:
                    m["img"]["prep_msg"] = msg
                m["img"].update(list_images(m["dir"]))
    for w, m in zip(workers, meta):
        info = m["img"]
        w["displayFiles"] = info.get("displayFiles", [])
        w["detailFiles"] = info.get("detailFiles", [])
        if info.get("prep_rc") not in (None, 0):
            w["_todo"].append("图片预处理失败：%s" % info.get("prep_msg", ""))

    # 5) 合并已有配置
    cfg_path = outdir / "relist-cfg.json"
    old_workers = {}
    if not args.no_merge and cfg_path.exists():
        try:
            old = json.loads(cfg_path.read_text(encoding="utf-8"))
            old_workers = {w.get("name"): w for w in old.get("workers", []) if isinstance(w, dict)}
        except Exception as e:
            log("WARN 已有 relist-cfg.json 读取失败（忽略）：%s" % e)
    for w in workers:
        kept = [] if args.fresh else merge_old(w, old_workers.get(w["name"]))
        if kept:
            log("%s 保留已填字段：%s" % (w["name"], ",".join(kept)))

    # 6) 写 cfg
    if only:
        merged = dict(old_workers)
        for w in workers:
            merged[w["name"]] = w
        out_workers = list(merged.values())
    else:
        out_workers = workers
        extra = [n for n in old_workers if n not in {w["name"] for w in workers}]
        if extra and not args.no_merge:
            log("注意：旧配置里有 %d 个 worker 不在本次表格中（已移除）：%s" % (len(extra), ",".join(extra)))
    cfg_path.write_text(json.dumps({"workers": out_workers}, ensure_ascii=False, indent=1), encoding="utf-8")

    # 7) image-hunt-cfg.json
    hunt_path = outdir / "image-hunt-cfg.json"
    old_hunt = {}
    if hunt_path.exists():
        try:
            old_hunt = {w.get("name"): w for w in json.loads(hunt_path.read_text(encoding="utf-8")).get("workers", [])}
        except Exception:
            old_hunt = {}
    hunt = []
    for w, m in zip(workers, meta):
        first_row = w["rows"][0] if w["rows"] else None
        img = table_imgs.get(first_row, "")
        prev = old_hunt.get(w["name"]) or {}
        ck = prev.get("cacheKey") or derive_cache_key(w, m["block"])
        hint = prev.get("hint") or ("%s %s %s" % (w.get("brand") or "", "/".join(w["cat"]), ck)).strip()
        entry = {
            "name": w["name"], "tableImage": img or prev.get("tableImage", ""), "hint": hint,
            "cacheKey": ck,
            "minSku": len(w["rows"]),
        }
        if prev.get("match"):
            entry["match"] = prev["match"]
        if prev.get("url"):
            entry["url"] = prev["url"]
        hunt.append(entry)
    if only and old_hunt:
        have = {x["name"] for x in hunt}
        hunt.extend([v for k, v in old_hunt.items() if k not in have])
    hunt_path.write_text(json.dumps({"workers": hunt}, ensure_ascii=False, indent=1), encoding="utf-8")

    # 8) run / pool（默认并发 3：多款自动并行，单款自动 1）
    run_path = outdir / "relist-run.json"
    if args.run_all or not run_path.exists():
        run_path.write_text(json.dumps({"names": [w["name"] for w in workers]}, ensure_ascii=False), encoding="utf-8")
    pool_path = outdir / "relist-pool.json"
    if args.pool or not pool_path.exists():
        n = args.pool or min(3, max(1, len(workers)))
        pool_path.write_text(json.dumps({"concurrency": max(1, min(4, n))}), encoding="utf-8")

    # 9) 报告
    lines = ["# table-to-config 报告", "", "- 表格：`%s`" % xlsx.as_posix(), "- 输出目录：`%s`" % outdir.as_posix(),
             "- 数据块：%d 个；本次生成 %d 个" % (len(blocks), len(workers))]
    if store_name:
        lines.append("- 店铺：%s —— 已写 relist-store.json，one-shot 开工前自动 `getStore` 核对/`switchStore` 切回" % store_name)
    elif stores:
        lines.append("- 店铺（表格店铺列）：%s —— 上架前先 `H.getStore` 核对/必要时 `H.switchStore`" % " / ".join(stores))
    lines.append("")
    for w, m in zip(workers, meta):
        im = m.get("img", {})
        lines.append("## %s（行 %s）" % (w["name"], "-".join(str(x) for x in (w["rows"][0], w["rows"][-1])) if len(w["rows"]) > 1 else str(w["rows"][0])))
        lines.append("- 类目：%s ｜ 模板：%s ｜ 品牌：%s" % (" / ".join(w["cat"]), (m["tpl"] or {}).get("id", "未匹配"), w.get("brand")))
        if w.get("_factory"):
            fx = w["_factory"]
            pretty = {"org": "厂家", "addr": "地址", "执行标准": "执行标准", "执行标准-旧": "执行标准",
                      "工业产品生产许可证编号": "许可证号"}
            filled = "、".join(pretty.get(k, k) for k in fx if k not in ("key", "source", "note", "note2", "org_alias"))
            extra = "；".join(x for x in (fx.get("note"), fx.get("note2")) if x)
            lines.append("- 工厂信息库命中：%s（自动预填：%s）%s" % (fx.get("key", ""), filled or "仅参考", ("；" + extra) if extra else ""))
        lines.append("- SKU：%d 个；价格：%s；图片：展示 %d / 详情 %d；预处理 rc=%s" % (
            len(w["rows"]), "/".join(sorted({str(s.get("vps")) for s in (w.get("skus") or [w.get("sku", {})])})), im.get("main"), im.get("detail"), im.get("prep_rc")))
        if w.get("_todo"):
            for t in w["_todo"]:
                lines.append("  - [ ] %s" % t)
        lines.append("")
    rep = outdir / "work" / "table-to-config-report.md"
    if sheet_path.exists():
        lines.insert(4, "- **开工前必看拼图**：`%s`（花 1 分钟扫一眼：品牌与包装图是否一致、空行是否误合并、有没有异款混放/缺图）" % sheet_path.as_posix())
    rep.write_text("\n".join(lines) + "\n", encoding="utf-8")

    # 控制台摘要
    for w in workers:
        log("%s rows=%s tpl=%s sku=%d todo=%d images=%d/%d" % (
            w["name"], ",".join(str(x) for x in w["rows"]), w.get("_template", "-"), len(w["rows"]),
            len(w.get("_todo") or []), len(w["displayFiles"]), len(w["detailFiles"])))
    log("已写：%s" % cfg_path)
    log("已写：%s" % hunt_path)
    log("报告：%s" % rep)
    log("下一步：按 %s 里的 [ ] 待办补属性（或让我补），然后 node validate-cfg.mjs \"%s\"" % (rep, outdir.as_posix()))
    if args.validate:
        val = SCRIPT_DIR / "validate-cfg.mjs"
        log("== 自动预检 validate-cfg ==")
        try:
            r = subprocess.run(["node", str(val), str(outdir)], text=True, encoding="utf-8", errors="replace")
            log("validate-cfg rc=%s" % r.returncode)
        except Exception as e:
            log("validate-cfg 运行失败：%s" % e)


if __name__ == "__main__":
    main()
