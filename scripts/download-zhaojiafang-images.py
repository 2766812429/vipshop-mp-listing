"""Read a 找家纺 goods page and selectively extract its cached image package."""
import argparse
import hashlib
import zlib
import tempfile
from listing_timing import timed
import json
import re
import shutil
import unicodedata
import zipfile
from pathlib import Path, PurePosixPath
from urllib.parse import urlparse
from urllib.request import Request, urlopen

UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36'

def request(url, referer=None):
    return urlopen(Request(url, headers={'User-Agent': UA, **({'Referer': referer} if referer else {})}), timeout=90)

def key(name):
    return re.sub(r'[^\w\u4e00-\u9fff]', '', unicodedata.normalize('NFKC', name).casefold()).replace('_','')

def read_product(url, snapshot):
    if snapshot:
        source = json.loads(snapshot.read_text(encoding='utf-8-sig'))
        return source['goods'], source.get('detail', [])
    with request(url) as response:
        text = response.read().decode('utf8')
    script = re.search(r'<script\b[^>]*\bid=["\']__NEXT_DATA__["\'][^>]*>(.*?)</script>', text, re.S)
    if not script:
        raise ValueError('缺少商品数据，可提供浏览器读取的 source.json')
    source = json.loads(script[1])
    return source['props']['pageProps']['goodsInfo'], list(dict.fromkeys(
        re.findall(r'<img\b[^>]*\bdata-src="(https://imgniu\.zhaojiafang\.com/[^"]+)"', text)))

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('url')
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--snapshot', type=Path, help='可选，本地 {goods,detail} 浏览器快照')
    parser.add_argument('--zip', type=Path, help='复用已有 ZIP，仅提取所选花型')
    parser.add_argument('--color', action='append', default=[], help='可重复，供应商花型名或 ID')
    parser.add_argument('--limit', type=int, default=30, help='每色最多提取的原图数')
    parser.add_argument('--cache-dir',type=Path)
    parser.add_argument('--timing-dir',type=Path)
    args = parser.parse_args()
    match = re.fullmatch(r'/goods/(\d+)/?', urlparse(args.url).path)
    if urlparse(args.url).hostname != 'detail.zhaojiafang.com' or not match:
        parser.error('需要找家纺商品链接 https://detail.zhaojiafang.com/goods/<id>')
    if args.limit < 1 or (args.zip and not args.color):
        parser.error('提取至少指定一个花型，--limit 必须大于 0')
    with timed(args.timing_dir, 'supplier-read', match[1]):
        goods, details = read_product(args.url, args.snapshot)
    product = goods['goods_detail']
    if str(product['goods_id']) != match[1]:
        raise ValueError('页面商品 ID 与输入不一致')
    spec = goods['spec']
    colors, = (s['spec'] for s in spec['spec'] if '颜色' in s['sp_name'] or '花型' in s['sp_name'])
    sizes, = (s['spec'] for s in spec['spec'] if '尺码' in s['sp_name'] or '规格' in s['sp_name'])
    selected = {}
    for value in args.color:
        color, = [c for c in colors if str(c['sp_value_id']) == value or key(c['sp_value']) == key(value)]
        selected[str(color['sp_value_id'])] = color
    args.out.mkdir(parents=True, exist_ok=True)
    package = goods.get('download', {}).get('all_image_url')
    archive = args.zip
    extracted = {}
    if selected:
        if not archive:
            if not package or urlparse(package).hostname != 'yimg.zhaojiafang.com':
                raise ValueError('没有可用的官方图包链接，请传 --zip')
            package_key=hashlib.sha256(package.encode()).hexdigest()[:20]
            package_dir=(args.cache_dir/'supplier-packages' if args.cache_dir else args.out)
            package_dir.mkdir(parents=True,exist_ok=True)
            archive = package_dir / f"{product['goods_commonid']}-{package_key}.zip"
            legacy=args.out / f"{product['goods_commonid']}-images.zip"
            if not args.cache_dir and legacy.exists():
                archive=legacy
            if not archive.exists():
                with timed(args.timing_dir,'download',match[1]), tempfile.TemporaryDirectory(dir=package_dir) as tmp:
                    partial=Path(tmp)/'download.zip'
                    with request(package,args.url) as response, partial.open('wb') as target:
                        shutil.copyfileobj(response,target)
                    with zipfile.ZipFile(partial):
                        pass
                    partial.replace(archive)
        with timed(args.timing_dir,'extract-images',match[1]), zipfile.ZipFile(archive, metadata_encoding='gb18030') as images:
            galleries = {}
            for item in images.infolist():
                path = PurePosixPath(item.filename.replace('\\', '/'))
                if not item.is_dir() and path.suffix.lower() in {'.jpg','.jpeg','.png','.webp'} and len(path.parts) >= 4 and path.parts[-3] == '1440':
                    galleries.setdefault(key(path.parts[-2]), {}).setdefault(path.parts[-2], []).append(item)
            for color_id, color in selected.items():
                matches = galleries.get(key(color['sp_value']), {})
                if len(matches) != 1:
                    raise ValueError(f"未找到唯一图包目录：{color['sp_value']}（{list(matches)}）")
                folder, members = next(iter(matches.items()))
                dest = args.out / 'gallery' / color_id
                dest.mkdir(parents=True, exist_ok=True)
                paths = []
                for i, item in enumerate(sorted(members, key=lambda v: v.filename)[:args.limit], 1):
                    target = dest / f'{i:03}{PurePosixPath(item.filename).suffix.lower()}'
                    asset_key=hashlib.sha256(f"{product['goods_commonid']}:{item.filename}:{item.CRC}:{item.file_size}".encode()).hexdigest()
                    cached = (args.cache_dir/'supplier-images'/(asset_key+target.suffix)) if args.cache_dir else target
                    def valid(file):
                        return file.is_file() and file.stat().st_size == item.file_size and zlib.crc32(file.read_bytes()) == item.CRC
                    if not valid(target):
                        if not valid(cached):
                            cached.parent.mkdir(parents=True,exist_ok=True)
                            with tempfile.TemporaryDirectory(dir=cached.parent) as tmp:
                                part=Path(tmp)/'image'
                                with images.open(item) as src, part.open('wb') as dst:
                                    shutil.copyfileobj(src,dst)
                                part.replace(cached)
                        if cached != target:
                            shutil.copyfile(cached,target)
                    paths.append(target.relative_to(args.out).as_posix())
                extracted[color_id] = {'archiveFolder': folder, 'files': paths}
    matrix = []
    for color in colors:
        cid = str(color['sp_value_id'])
        by_size = spec['data'].get(cid, {})
        for size in sizes:
            sid = str(size['sp_value_id'])
            sku = by_size.get(sid)
            matrix.append({'colorId':cid,'sizeId':sid,'sku':sku,
                'available':bool(sku and str(sku['goods_state']) == '1' and int(sku['goods_storage']) > 0)})
    data = {'source':args.url,'product':product,'colors':colors,'sizes':sizes,'skuMatrix':matrix,
            'detailCandidates':details,'packageUrl':package,'archive':str(archive.resolve()) if archive else None,'extracted':extracted}
    (args.out/'zhaojiafang.json').write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf8')
    print(f"{len(colors)} 色 × {len(sizes)} 规格，提取 {len(extracted)} 色，供货明细已保存")

if __name__ == '__main__':
    main()
