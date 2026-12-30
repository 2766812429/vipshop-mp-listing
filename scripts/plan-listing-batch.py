"""Create a reviewable batch plan from a workbook and supplier manifests."""
import argparse
from collections import Counter
from decimal import Decimal, InvalidOperation
import importlib.util
import json
from pathlib import Path
import re
import unicodedata
from listing_timing import summary, timed

def load_table_reader():
    spec = importlib.util.spec_from_file_location('table_to_config', Path(__file__).with_name('table-to-config.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

def key(value):
    return re.sub(r'\s+', '', unicodedata.normalize('NFKC', str(value))).casefold().replace('×','*')

def match(value, options):
    if value in (None, ''):
        return None
    exact = [o for o in options if str(o['sp_value']) == str(value).strip()]
    matches = exact or [o for o in options if key(o['sp_value']) == key(value)]
    return matches[0] if len(matches) == 1 else None

def source_key(url):
    return str(url).strip().rstrip('/')

def plan(args):
    reader = load_table_reader()
    manifests = {}
    for file in args.supplier:
        data = json.loads(file.read_text(encoding='utf-8-sig'))
        url = source_key(data['source'])
        if url in manifests:
            raise ValueError(f'供应商清单重复：{url}')
        manifests[url] = data
    report = {}
    with timed(args.timing_dir, 'read-table', args.xlsx.name):
        blocks, header, stores = reader.read_table(args.xlsx, diagnostics=report)
    issues = list(report['priceErrors'])
    if any(store != args.store for store in stores):
        issues.append({'type':'store_mismatch','configured':args.store,'tableStores':stores})
    if not blocks:
        issues.append({'type':'empty_table'})
    products = []
    for block in blocks:
        # Some worksheets continue the product on rows with only a size or color.
        sections = []
        last_url = ''
        for row, fields, cat in block:
            url = source_key(fields.get('link') or last_url)
            if not sections or url != last_url:
                sections.append([])
            sections[-1].append((row,fields,cat))
            last_url = url
        for section in sections:
            first = section[0][1]
            url = source_key(first.get('link') or '')
            supplier = manifests.get(url)
            color_specs = supplier['colors'] if supplier else []
            size_specs = supplier['sizes'] if supplier else []
            stock = {(str(x['colorId']),str(x['sizeId'])):x for x in supplier['skuMatrix']} if supplier else {}
            pattern = str(first.get('code') or '')
            expanded = '颜色' in pattern and '尺码' in pattern
            product = {'rows':[r for r,_,_ in section],'source':url,'title':first.get('title'),
                       'brand':first.get('brand'),'category':reader.block_cat(section),'groups':[]}
            if url and not supplier:
                issues.append({'row':section[0][0],'type':'supplier_manifest_required','url':url})
            if supplier:
                product['supplierProductId'] = supplier['product'].get('goods_id')
            skus = []
            for row, fields, _ in section:
                raw_size, raw_color = fields.get('size'), fields.get('color')
                price = fields.get('price')
                if price is None:
                    issues.append({'row':row,'type':'missing_price'})
                row_size = match(raw_size,size_specs)
                row_color = match(raw_color,color_specs)
                if supplier and not row_size:
                    issues.append({'row':row,'type':'unmatched_size','value':raw_size})
                if supplier and not row_color and (raw_color or not expanded):
                    issues.append({'row':row,'type':'unmatched_color','value':raw_color})
                choices = [row_color] if row_color else (color_specs if expanded and not raw_color else [None])
                for color in choices:
                    cname = color['sp_value'] if color else raw_color
                    sname = row_size['sp_value'] if row_size else raw_size
                    raw_code = fields.get('code')
                    code = reader.fmt_num(raw_code) if raw_code not in (None,'') else ''
                    if expanded and cname and sname:
                        code = pattern.replace('颜色',re.sub(r'[\s-]+','',str(cname))).replace('尺码',re.sub(r'[\s-]+','',str(sname)))
                    if not code or ('颜色' in code and '尺码' in code):
                        issues.append({'row':row,'type':'missing_code'})
                        code = None
                    supply = stock.get((str(color['sp_value_id']),str(row_size['sp_value_id']))) if color and row_size else None
                    if supplier and color and row_size and not (supply and supply['available']):
                        issues.append({'row':row,'type':'unavailable_supplier_sku','color':cname,'size':sname})
                    if supply and supply.get('sku') and fields.get('cost') not in (None,''):
                        try:
                            if Decimal(str(fields['cost'])) != Decimal(str(supply['sku']['goods_price'])):
                                issues.append({'row':row,'type':'supplier_cost_mismatch','color':cname,'size':sname})
                        except (InvalidOperation, KeyError):
                            issues.append({'row':row,'type':'invalid_cost'})
                    skus.append({'row':row,'code':code,'price':price,'cost':fields.get('cost'),
                                 'color':cname,'size':sname,'inventory':fields.get('inv'),
                                 'supplierColorId':color['sp_value_id'] if color else None,
                                 'supplierSizeId':row_size['sp_value_id'] if row_size else None,
                                 'supplierAvailable':supply['available'] if supply else None})
            colors = list(dict.fromkeys(s['color'] for s in skus))
            for offset in range(0,len(colors),args.max_colors):
                group = colors[offset:offset+args.max_colors]
                product['groups'].append({'colors':group,'skus':[
                    sku for color in group for sku in skus if sku['color']==color]})
            products.append(product)
    all_skus = [s for p in products for g in p['groups'] for s in g['skus']]
    counts = Counter(s['code'] for s in all_skus if s['code'])
    for code,n in counts.items():
        if n>1:
            issues.append({'type':'duplicate_code','code':code,'rows':sorted({s['row'] for s in all_skus if s['code']==code})})
    return {'workbook':str(args.xlsx.resolve()),'store':args.store,'headerRow':header,
            'priceColumns':report['priceColumns'],'products':products,'skuCount':len(all_skus),
            'ok':not issues,'issues':issues}

def main():
    ap=argparse.ArgumentParser(description=__doc__)
    commands=ap.add_subparsers(dest='command',required=True)
    p=commands.add_parser('plan')
    p.add_argument('xlsx',type=Path)
    p.add_argument('--store',required=True)
    p.add_argument('--supplier',type=Path,action='append',default=[])
    p.add_argument('--max-colors',type=int,default=6)
    p.add_argument('--timing-dir',type=Path)
    p.add_argument('--out',type=Path,required=True)
    t=commands.add_parser('timing')
    t.add_argument('directory',type=Path)
    t.add_argument('--out',type=Path,required=True)
    args=ap.parse_args()
    if args.command=='plan':
        if args.max_colors<1:
            ap.error('--max-colors 必须大于零')
        with timed(args.timing_dir,'batch-plan',args.xlsx.name):
            result=plan(args)
    else:
        result=summary([json.loads(f.read_text(encoding='utf8')) for f in sorted(args.directory.glob('*.json'))])
    args.out.parent.mkdir(parents=True,exist_ok=True)
    args.out.write_text(json.dumps(result,ensure_ascii=False,indent=2,default=str),encoding='utf8')
    print(args.out)
    return 2 if result.get('ok') is False else 0

if __name__=='__main__':
    raise SystemExit(main())
