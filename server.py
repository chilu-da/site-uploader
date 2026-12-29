#!/usr/bin/env python3
"""Temporary static website hosting. Standard-library only; never runs uploads."""
import argparse
import contextlib
import datetime as dt
import io
import hashlib
import json
import mimetypes
import os
from pathlib import Path, PurePosixPath
import re
import secrets
import shutil
import socket
import sqlite3
import stat
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, unquote, urlparse
import zipfile

ROOT = Path(__file__).resolve().parent
WEB = ROOT / 'web'
MAX_UPLOAD = 100 * 1024**2
MAX_UNPACKED = 350 * 1024**2
MAX_FILES = 12000
MAX_STORAGE = 2 * 1024**3
ID_RE = re.compile(r'^[a-f0-9]{20}$')
OUTPUT_DIRS = ('dist', 'build', 'out', '.output/public', 'public', 'docs', '_site', 'www', 'site', 'browser')
SKIP_NAMES = {'__MACOSX', 'node_modules', '.git', '.DS_Store', '.env', '.npmrc', '.ssh', 'desktop.ini', 'thumbs.db'}
MIME = {'.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8'}

class UploadError(Exception):
    pass

def local_ip():
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(('192.0.2.1', 80))
            return s.getsockname()[0]
    except OSError:
        return '127.0.0.1'

def now_iso(timestamp):
    return dt.datetime.fromtimestamp(timestamp, tz=dt.timezone.utc).isoformat().replace('+00:00', 'Z')

def ignored(parts):
    return any(p in SKIP_NAMES or (p.startswith('.') and p not in {'.well-known', '.output'}) or p.lower().endswith(('.pem', '.key', '.p12', '.sqlite', '.sqlite3')) for p in parts)

def archive_path(name):
    if '\\' in name or '\x00' in name or name.startswith('/') or re.match(r'^[A-Za-z]:', name):
        raise UploadError('ZIPに不正なファイルパスが含まれています。')
    p = PurePosixPath(name)
    if any(x == '..' for x in p.parts):
        raise UploadError('ZIPに不正なファイルパスが含まれています。')
    return p.parts

def safe_extract(source, target):
    total, count, seen = 0, 0, set()
    try:
        with zipfile.ZipFile(source) as z:
            if len(z.infolist()) > MAX_FILES:
                raise UploadError('ZIP内のファイル数が上限を超えています。')
            for entry in z.infolist():
                parts = archive_path(entry.filename)
                if not parts or ignored(parts):
                    continue
                if stat.S_ISLNK(entry.external_attr >> 16):
                    raise UploadError('ZIP内のシンボリックリンクには対応していません。')
                if entry.flag_bits & 1:
                    raise UploadError('パスワード付きZIPには対応していません。')
                key = '/'.join(parts).casefold()
                if key in seen:
                    raise UploadError('ZIP内に重複するファイル名があります。')
                seen.add(key)
                out = target.joinpath(*parts)
                if entry.is_dir():
                    out.mkdir(parents=True, exist_ok=True)
                    continue
                total += entry.file_size
                count += 1
                if total > MAX_UNPACKED:
                    raise UploadError('ZIP展開後の容量が350 MBを超えています。')
                out.parent.mkdir(parents=True, exist_ok=True)
                with z.open(entry) as inp, out.open('xb') as dst:
                    shutil.copyfileobj(inp, dst, 65536)
    except (zipfile.BadZipFile, RuntimeError, NotImplementedError, OSError) as exc:
        raise UploadError('ZIPを展開できませんでした。ファイルを確認してください。') from exc
    if not count:
        raise UploadError('ZIP内に公開できるファイルがありません。')


def is_index(folder):
    return (folder / 'index.html').is_file() or (folder / 'index.htm').is_file()

def choose_site_root(extracted):
    # ZIP may contain the output itself or one enclosing project directory.
    roots = [extracted]
    children = sorted((d for d in extracted.iterdir() if d.is_dir()), key=lambda p:p.name)
    if len(children) == 1 and not is_index(extracted):
        roots.append(children[0])
    # Prefer compiled output when a ZIP includes both source and build output.
    for root in roots:
        for relative in OUTPUT_DIRS:
            p = root / relative
            if relative == 'public' and (root / 'package.json').is_file():
                continue
            if is_index(p):
                return p
            # Angular/application build output can nest one level before browser/.
            if p.is_dir():
                for child in p.iterdir():
                    if child.is_dir() and is_index(child / 'browser'):
                        return child / 'browser'
                    if child.is_dir() and is_index(child):
                        return child
    for root in roots:
        if is_index(root):
            if (root / 'package.json').is_file():
                raise UploadError('ソースコードのZIPです。ビルド後の公開用フォルダ（dist、build、outなど）をZIPにしてアップロードしてください。')
            return root
    # Permit simple sites with another HTML filename, including one wrapper folder.
    for root in roots:
        pages = [p for p in root.iterdir() if p.is_file() and p.suffix.lower() in {'.html','.htm'}]
        if len(pages) == 1:
            if (root / 'package.json').is_file():
                raise UploadError('ビルド後の公開用フォルダをZIPにしてください。')
            return root
    raise UploadError('公開用のHTMLが見つかりません。サイトをビルドし、index.htmlを含むフォルダをZIPにしてください。')

class Store:
    def __init__(self, data, base_url, url_template=''):
        self.data = data.resolve()
        self.sites = self.data / 'sites'
        self.sites.mkdir(parents=True, exist_ok=True)
        self.db = self.data / 'uploads.sqlite3'
        self.base_url = base_url.rstrip('/')
        self.url_template = url_template
        self.host_regex = None
        if url_template:
            parsed = urlparse(url_template.replace('{id}', 'SAMPLEID'))
            if parsed.scheme not in {'http', 'https'} or not parsed.hostname or 'sampleid' not in parsed.hostname or parsed.path not in {'', '/'} or parsed.query or parsed.fragment or parsed.username:
                raise ValueError('SITE_URL_TEMPLATE must contain {id} in the hostname and no path')
            self.host_regex = re.compile('^' + re.escape(parsed.hostname).replace('sampleid', '([a-f0-9]{20})') + '$')
        self.lock = threading.RLock()
        with self.connect() as db:
            db.execute('CREATE TABLE IF NOT EXISTS sites (id TEXT PRIMARY KEY, name TEXT, size INTEGER, created REAL, expires REAL, entry TEXT, spa INTEGER)')
            if not any(r['name']=='owner' for r in db.execute('PRAGMA table_info(sites)')): db.execute('ALTER TABLE sites ADD COLUMN owner TEXT')
        self.purge()

    @contextlib.contextmanager
    def connect(self):
        db = sqlite3.connect(self.db, timeout=15)
        db.row_factory = sqlite3.Row
        try:
            with db: yield db
        finally: db.close()

    def url(self, ident):
        return self.url_template.replace('{id}', ident).rstrip('/') + '/' if self.url_template else f'{self.base_url}/s/{ident}/'

    def serialize(self, row):
        return dict(id=row['id'], name=row['name'], size=row['size'], created=now_iso(row['created']), expires=now_iso(row['expires']), url=self.url(row['id']), spa=bool(row['spa']))

    def purge(self):
        with self.lock, self.connect() as db:
            cutoff = time.time()
            expired = db.execute('SELECT id FROM sites WHERE expires <= ?', (cutoff,)).fetchall()
            for r in expired:
                shutil.rmtree(self.sites / r['id'], ignore_errors=True)
            db.execute('DELETE FROM sites WHERE expires <= ?', (cutoff,))

    def list(self, owner=None):
        self.purge()
        with self.connect() as db:
            rows=db.execute('SELECT * FROM sites WHERE expires > ? ORDER BY created DESC', (time.time(),))
            return [self.serialize(r) for r in rows if owner is None or r['owner']==owner]

    def get(self, ident):
        if not ID_RE.fullmatch(ident): return None
        with self.connect() as db:
            return db.execute('SELECT * FROM sites WHERE id = ? AND expires > ?', (ident, time.time())).fetchone()

    def delete(self, ident, owner=None):
        if not ID_RE.fullmatch(ident): return False
        with self.lock, self.connect() as db:
            result = db.execute('DELETE FROM sites WHERE id = ?', (ident,)) if owner is None else db.execute('DELETE FROM sites WHERE id = ? AND owner = ?', (ident,owner))
            if result.rowcount: shutil.rmtree(self.sites / ident, ignore_errors=True)
            return result.rowcount > 0

    def add(self, name, days, spa, source, size, owner=None):
        name = Path(name.replace('\\', '/')).name[:240]
        if not name or Path(name).suffix.lower() not in {'.html', '.htm', '.zip'}:
            raise UploadError('HTMLまたはZIPファイルを選んでください。')
        if not 1 <= days <= 100:
            raise UploadError('公開期間は1〜100日で指定してください。')
        self.purge()
        with tempfile.TemporaryDirectory(prefix='upload-', dir=self.data) as tmp:
            extracted = Path(tmp) / 'extracted'; extracted.mkdir()
            if name.lower().endswith('.zip'):
                safe_extract(source, extracted)
                root = choose_site_root(extracted)
                python_server = any(p.is_file() and re.search(r'\b(?:http\.server|ThreadingHTTPServer|HTTPServer|flask|FastAPI|django|uvicorn)\b', p.read_bytes()[:65536].decode('utf-8', 'replace')) for p in (root / n for n in ('server.py','app.py','main.py','wsgi.py','asgi.py','manage.py')))
                if python_server:
                    for p in root.rglob('*'):
                        if p.is_file() and p.suffix.lower() in {'.html','.htm','.js','.mjs','.ts','.jsx','.tsx'}:
                            with p.open('rb') as f: head=f.read(524288).decode('utf-8','replace')
                            if re.search(r'['+"\""+r"'`"+r']/api/',head):
                                raise UploadError('このZIPにはPythonで動くサーバーが含まれています。ログインやデータ保存などを利用するには、Pythonサーバーも別途デプロイする必要があります。')
            else:
                root = extracted
                with (root / 'index.html').open('wb') as dst:
                    shutil.copyfileobj(source, dst)
            entry = 'index.html' if (root / 'index.html').exists() else ('index.htm' if (root / 'index.htm').exists() else next(p.name for p in root.iterdir() if p.is_file() and p.suffix.lower() in {'.html','.htm'}))
            stored_size = sum(p.stat().st_size for p in root.rglob('*') if p.is_file())
            ident = secrets.token_hex(10)
            created = time.time(); expires = created + days * 86400
            with self.lock, self.connect() as db:
                used = db.execute('SELECT COALESCE(SUM(size), 0) FROM sites').fetchone()[0]
                if used + stored_size > MAX_STORAGE:
                    raise UploadError('保存容量の上限に達しました。不要なサイトを削除してください。')
                shutil.move(str(root), self.sites / ident)
                try:
                    db.execute('INSERT INTO sites (id,name,size,created,expires,entry,spa,owner) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', (ident, name, stored_size, created, expires, entry, int(spa), owner))
                except Exception:
                    shutil.rmtree(self.sites / ident, ignore_errors=True)
                    raise
            return self.serialize(self.get(ident))

class Base(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    server_version = 'SiteUploader/1.0'
    def setup(self):
        super().setup(); self.connection.settimeout(90)
    def output(self, status, body, content_type='text/plain; charset=utf-8', headers=None):
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        for k,v in (headers or {}).items(): self.send_header(k, v)
        self.end_headers()
        if self.command != 'HEAD':
            with contextlib.suppress(BrokenPipeError, ConnectionResetError): self.wfile.write(body)
    def json(self, status, obj):
        self.output(status, json.dumps(obj, ensure_ascii=False).encode(), 'application/json; charset=utf-8', {'X-Frame-Options':'DENY'})
    def file(self, p, extra=None):
        try:
            with p.open('rb') as f:
                self.send_response(200)
                self.send_header('Content-Type', MIME.get(p.suffix.lower(), mimetypes.guess_type(p.name)[0] or 'application/octet-stream'))
                self.send_header('Content-Length', str(os.fstat(f.fileno()).st_size))
                self.send_header('Cache-Control', 'no-store')
                self.send_header('X-Content-Type-Options', 'nosniff')
                for k,v in (extra or {}).items(): self.send_header(k, v)
                self.end_headers()
                if self.command != 'HEAD':
                    with contextlib.suppress(BrokenPipeError, ConnectionResetError): shutil.copyfileobj(f, self.wfile, 65536)
        except FileNotFoundError: self.output(404, 'ファイルが見つかりません。'.encode())

class Admin(Base):
    def valid_host(self):
        host = self.headers.get('Host', '').split(':')[0].lower()
        return host in {'localhost', '127.0.0.1'}
    def do_GET(self):
        if not self.valid_host(): return self.json(403, {'error':'管理画面はこの端末で開いてください。'})
        path = urlparse(self.path).path
        if path == '/api/sites':
            owner=self.owner()
            if not owner or not self.can_write(): return self.json(400, {'error':'ページを開き直してください。'})
            return self.json(200, {'sites':self.server.store.list(owner), 'maxUpload':MAX_UPLOAD, 'subdomain':bool(self.server.store.url_template), 'publicBase':self.server.store.base_url})
        files = {'/':'index.html', '/index.html':'index.html', '/style.css':'style.css', '/app.js':'app.js', '/brand.svg':'brand.svg', '/favicon.svg':'favicon.svg', '/ui-jp.woff':'ui-jp.woff'}
        if re.fullmatch(r'/(?:favicon(?:-[0-9a-f]{10})?\.(?:svg|ico)|favicon-[0-9a-f]{10}-(?:16|32|64|128)\.png|apple-touch-icon(?:-[0-9a-f]{10})?\.png)', path):
            files[path] = path[1:]
        if path in files:
            return self.file(WEB / files[path], {'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'", 'X-Frame-Options':'DENY'})
        self.json(404, {'error':'ページが見つかりません。'})
    def owner(self):
        token=self.headers.get('X-Uploader-Owner', '')
        return hashlib.sha256(token.encode()).hexdigest() if re.fullmatch(r'[a-f0-9]{64}', token) else None
    def can_write(self):
        return self.valid_host() and self.headers.get('X-Uploader-Request') == '1' and self.headers.get('Sec-Fetch-Site', 'same-origin') in {'same-origin', 'none'}
    def do_POST(self):
        if not self.can_write():
            self.close_connection=True; return self.json(403, {'error':'管理画面から操作してください。'})
        owner=self.owner()
        if not owner: return self.json(400, {'error':'ページを開き直してください。'})
        parsed = urlparse(self.path)
        if parsed.path != '/api/sites': return self.json(404, {'error':'ページが見つかりません。'})
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if length <= 0 or length > MAX_UPLOAD: raise UploadError('ファイルは100 MB以下にしてください。')
            q = parse_qs(parsed.query)
            name = q.get('name', [''])[0]
            days = int(q.get('days', ['7'])[0]); spa = q.get('spa', ['1'])[0] == '1'
            if not 1 <= days <= 100: raise UploadError('公開期間は1〜100日で指定してください。')
            if Path(name).suffix.lower() not in {'.html','.htm','.zip'}: raise UploadError('HTMLまたはZIPファイルを選んでください。')
            with tempfile.TemporaryFile(dir=self.server.store.data) as f:
                remaining = length
                while remaining:
                    chunk = self.rfile.read(min(65536, remaining))
                    if not chunk: raise UploadError('アップロードが中断されました。')
                    f.write(chunk); remaining -= len(chunk)
                f.seek(0)
                result = self.server.store.add(name, days, spa, f, length, owner)
            self.json(201, {'site':result})
        except (UploadError, ValueError) as exc:
            self.close_connection=True; self.json(400, {'error':str(exc) if isinstance(exc, UploadError) else '公開期間を確認してください。'})
        except (OSError, sqlite3.Error) as exc:
            print('Upload error:', exc, flush=True); self.close_connection=True; self.json(500, {'error':'ファイルを保存できませんでした。サーバーの保存容量を確認してください。'})
    def do_DELETE(self):
        if not self.can_write(): return self.json(403, {'error':'管理画面から操作してください。'})
        match = re.fullmatch(r'/api/sites/([a-f0-9]{20})', urlparse(self.path).path)
        if not match: return self.json(404, {'error':'サイトが見つかりません。'})
        owner=self.owner()
        if not owner: return self.json(400, {'error':'ページを開き直してください。'})
        if not self.server.store.delete(match[1],owner): return self.json(404, {'error':'サイトはすでに削除されています。'})
        self.json(200, {'deleted':True})

class Content(Base):
    def do_HEAD(self): return self.do_GET()
    def missing(self):
        self.output(404, '<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>サイトが見つかりません</title><body style="font-family:Noto Sans JP,system-ui,sans-serif;margin:clamp(1.5rem,7vw,5rem);color:#1F2021"><h1>サイトが見つかりません</h1><p>URLが間違っているか、公開期間が終了しています。</p><p><a href="https://site-uploader.chilu.workers.dev/" style="color:#2469A7;text-decoration:underline;text-underline-offset:.2em">← サイトアップローダーに戻る</a></p></body></html>'.encode(), 'text/html; charset=utf-8')
    def redirect(self, target):
        self.output(307, b'', headers={'Location':target})
    def do_GET(self):
        if self.headers.get('Service-Worker') == 'script': return self.output(403, b'Service Worker registration is disabled.')
        parsed = urlparse(self.path)
        raw_path = parsed.path
        store = self.server.store
        host = self.headers.get('Host', '').split(':')[0].lower()
        host_match = store.host_regex.fullmatch(host) if store.host_regex else None
        # Unique hostname is preferred: supports root-relative assets and routing.
        if host_match:
            ident = host_match[1]; rel = raw_path.lstrip('/')
        else:
            match = re.match(r'^/s/([a-f0-9]{20})(/.*)?$', raw_path)
            if match:
                ident = match[1]
                if not match[2]: return self.redirect(raw_path + '/' + ('?' + parsed.query if parsed.query else ''))
                rel = match[2].lstrip('/')
            else:
                # Compatibility for root-relative asset requests from a published site.
                referer = urlparse(self.headers.get('Referer', ''))
                r = re.match(r'^/s/([a-f0-9]{20})(?:/|$)', referer.path)
                if r and referer.netloc.lower() == self.headers.get('Host', '').lower() and store.get(r[1]):
                    return self.redirect('/s/' + r[1] + '/' + raw_path.lstrip('/') + ('?' + parsed.query if parsed.query else ''))
                return self.missing()
        row = store.get(ident)
        if not row: return self.missing()
        rel = unquote(rel)
        try: parts = archive_path(rel)
        except UploadError: return self.missing()
        if ignored(parts): return self.missing()
        root = (store.sites / ident).resolve()
        path = root.joinpath(*parts).resolve()
        if not path.is_relative_to(root): return self.missing()
        if not parts: path = root / row['entry']
        elif path.is_dir():
            if not raw_path.endswith('/'): return self.redirect(raw_path + '/' + ('?' + parsed.query if parsed.query else ''))
            path = path / ('index.html' if (path / 'index.html').exists() else 'index.htm')
        elif not path.is_file() and not path.suffix and (path.with_suffix('.html')).is_file(): path = path.with_suffix('.html')
        if not path.is_file():
            accept = self.headers.get('Accept', '')
            if row['spa'] and 'text/html' in accept and not PurePosixPath(rel).suffix: path = root / row['entry']
            else: return self.missing()
        extra = {'Referrer-Policy':'same-origin', 'Access-Control-Allow-Origin':'*', 'Permissions-Policy':'camera=(), microphone=(), geolocation=()'}
        self.file(path, extra)


def main():
    parser = argparse.ArgumentParser(description='Site Uploader')
    parser.add_argument('--admin-port', type=int, default=8080)
    parser.add_argument('--content-port', type=int, default=8081)
    parser.add_argument('--content-bind', default='0.0.0.0')
    parser.add_argument('--data-dir', type=Path, default=ROOT / 'data')
    parser.add_argument('--public-base', default=os.getenv('SITE_PUBLIC_BASE_URL', ''))
    parser.add_argument('--url-template', default=os.getenv('SITE_URL_TEMPLATE', ''))
    args = parser.parse_args()
    base = args.public_base or f'http://{local_ip()}:{args.content_port}'
    store = Store(args.data_dir, base, args.url_template)
    admin = ThreadingHTTPServer(('127.0.0.1', args.admin_port), Admin); admin.store = store
    content = ThreadingHTTPServer((args.content_bind, args.content_port), Content); content.store = store
    stop = threading.Event()
    def sweep():
        while not stop.wait(30):
            try: store.purge()
            except Exception as e: print('Cleanup error:', e, flush=True)
    for fn in (content.serve_forever, sweep): threading.Thread(target=fn, daemon=True).start()
    print(f'管理画面: http://localhost:{args.admin_port}/\n公開URL: {store.url_template or store.base_url}\n終了: Ctrl+C', flush=True)
    try: admin.serve_forever()
    except KeyboardInterrupt: pass
    finally:
        stop.set(); content.shutdown(); content.server_close(); admin.server_close()

if __name__ == '__main__': main()
