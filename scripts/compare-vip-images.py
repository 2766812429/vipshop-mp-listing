"""Compare the pixels of prepared images with the platform's saved images."""
import json
import base64
import hashlib
import tempfile
from pathlib import Path
from urllib.error import HTTPError
import sys
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from urllib.parse import urlparse
from urllib.request import Request, urlopen
from PIL import Image, ImageChops, ImageOps, ImageStat

TILE = (32, 32)
MAX_BYTES = 16 * 1024 * 1024

def thumbnail(image):
    return image.resize(TILE, Image.Resampling.LANCZOS)

def remote_image(url, cache_dir=None):
    parsed = urlparse(url)
    host = parsed.hostname or ''
    if parsed.scheme != 'https' or not any(
        host == suffix or host.endswith('.' + suffix)
        for suffix in ('vpimg1.com', 'vpimg2.com', 'vipstatic.com', 'vip.com')
    ):
        raise ValueError('非唯品会图片地址')
    headers={'User-Agent':'Mozilla/5.0','Referer':'https://pos-mp-admin.vip.com/'}
    entry = Path(cache_dir)/'verified-thumbnails-v1'/(hashlib.sha256(url.encode()).hexdigest()+'.json') if cache_dir else None
    if entry:
        try:
            saved=json.loads(entry.read_text(encoding='utf8'))
            tile=Image.frombytes('RGB',TILE,base64.b64decode(saved['pixels'],validate=True))
            size=tuple(saved['size'])
            headers.update(saved['validators'])
        except (OSError,ValueError,KeyError):
            saved=None
    else:
        saved=None
    try:
        with urlopen(Request(url,headers=headers),timeout=15) as response:
            data=response.read(MAX_BYTES+1)
            validators={target:response.headers[source] for target,source in
                        [('If-None-Match','ETag'),('If-Modified-Since','Last-Modified')] if response.headers.get(source)}
    except HTTPError as error:
        if error.code == 304 and saved:
            return tile,size
        raise
    if len(data)>MAX_BYTES:
        raise ValueError('图片响应超过读取上限')
    with Image.open(BytesIO(data)) as image:
        tile,size=thumbnail(image.convert('RGB')),image.size
    if entry and validators:
        entry.parent.mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(dir=entry.parent) as temporary:
            part=Path(temporary)/'thumb'
            part.write_text(json.dumps({'pixels':base64.b64encode(tile.tobytes()).decode(),
                'size':size,'validators':validators}),encoding='utf8')
            part.replace(entry)
    return tile,size


def compare_panels(payload):
    panels = payload['panels']
    local, remote, scores = {}, {}, {}
    urls = {item['src'] for panel in panels for item in panel['images'] if item['width']}
    def fetch(url):
        try:
            return url, remote_image(url, payload.get("cacheDir"))
        except Exception as error:
            return url, str(error)
    with ThreadPoolExecutor(max_workers=8) as pool:
        remote.update(pool.map(fetch, urls))

    def score(file, got, size, crop, src):
        score_key=(file,src,crop)
        if score_key in scores:
            return scores[score_key]
        key = (file, size if crop else None)
        if key not in local:
            with Image.open(file) as source:
                rgb = ImageOps.exif_transpose(source).convert('RGB')
                if crop:
                    rgb = ImageOps.fit(rgb, size, Image.Resampling.LANCZOS)
                local[key] = thumbnail(rgb)
        delta = ImageChops.difference(local[key], got)
        scores[score_key] = round(sum(ImageStat.Stat(delta).mean) / 3, 3)
        return scores[score_key]

    result = []
    for panel in panels:
        files, images = panel['files'], panel['images']
        crop = panel['kind'] == 'list'
        items, issues = [], []
        for i, image in enumerate(images):
            target = remote.get(image['src'])
            if target is None or isinstance(target, str):
                items.append({'error': target or '图片未加载', 'broken': not image['width']})
                issues.append({'position': i + 1, **items[-1]})
                continue
            got, size = target
            distances = []
            if payload.get('matrix') or len(files) > 1:
                distances = [score(file, got, size, crop, image['src']) for file in files]
            aligned = distances[i] if distances and i < len(files) else (
                score(files[i], got, size, crop, image['src']) if i < len(files) else None)
            items.append({'distances': distances, 'distance': aligned})
            better = bool(distances and aligned is not None and min(distances) + 1 < aligned)
            if aligned is None or aligned > 12 or better:
                issues.append({'position': i + 1, 'difference': aligned, 'expectedFile': files[i] if i < len(files) else None,
                               'closestExpectedPosition': distances.index(min(distances))+1 if distances else None})
        for i in range(len(images), len(files)):
            issues.append({'position': i + 1, 'error': '缺图', 'expectedFile': files[i]})
        result.append({'id': panel['id'], 'ok': not issues, 'issues': issues, 'items': items})
    return result

if __name__ == '__main__':
    print(json.dumps(compare_panels(json.load(sys.stdin)), ensure_ascii=True))

