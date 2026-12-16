#!/usr/bin/env python3
"""Generate Wrangler configs after creating one shared KV namespace."""
import argparse,json,re
from pathlib import Path
p=argparse.ArgumentParser()
p.add_argument('namespace_id');p.add_argument('content_base');p.add_argument('--prefix',default='site-uploader');p.add_argument('--site-url-template',default='')
a=p.parse_args()
if not re.fullmatch(r'[a-f0-9]{32}',a.namespace_id):p.error('KV namespace ID must be 32 hexadecimal characters')
if not a.content_base.startswith('https://'):p.error('provide the HTTPS content worker URL')
root=Path(__file__).resolve().parent
for role in ['admin','content']:
    config={'name':a.prefix if role=='admin' else a.prefix+'-content','main':'worker.mjs','compatibility_date':'2026-12-16','workers_dev':True,'preview_urls':False,'kv_namespaces':[{'binding':'SITES','id':a.namespace_id}],'vars':{'MODE':role,'CONTENT_BASE':a.content_base.rstrip('/')},'observability':{'enabled':True}}
    if a.site_url_template:config['vars']['SITE_URL_TEMPLATE']=a.site_url_template
    if role=='admin':config['assets']={'directory':'../web','binding':'ASSETS','run_worker_first':True}
    (root/f'wrangler.{role}.json').write_text(json.dumps(config,indent=2)+'\n')
    print(root/f'wrangler.{role}.json')
