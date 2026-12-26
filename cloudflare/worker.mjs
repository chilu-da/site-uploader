// Deploy this module twice: admin and content. The KV namespace is shared.
const MB=1024*1024,MAX_UPLOAD=20*MB,MAX_EXPANDED=40*MB,MAX_FILES=200,MAX_SITES=100;
const ID=/^[a-f0-9]{32}$/;
const MIME={html:'text/html; charset=utf-8',htm:'text/html; charset=utf-8',css:'text/css; charset=utf-8',js:'text/javascript; charset=utf-8',mjs:'text/javascript; charset=utf-8',json:'application/json',svg:'image/svg+xml',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp',avif:'image/avif',ico:'image/x-icon',woff:'font/woff',woff2:'font/woff2',ttf:'font/ttf',otf:'font/otf',wasm:'application/wasm',webmanifest:'application/manifest+json',xml:'application/xml',pdf:'application/pdf',txt:'text/plain; charset=utf-8',mp4:'video/mp4',webm:'video/webm',mp3:'audio/mpeg',ogg:'audio/ogg',map:'application/json'};
const mime=p=>MIME[p.split('.').at(-1).toLowerCase()]||'application/octet-stream';
const json=(obj,status=200)=>new Response(JSON.stringify(obj),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const fail=(message,status=400)=>json({error:message},status);
const safe=p=>p&&!p.startsWith('/')&&!p.includes('\\')&&!p.includes('\0')&&!/^[a-z]:/i.test(p)&&p.split('/').every(s=>s&&s!=='.'&&s!=='..');
const excluded=p=>p.split('/').some(x=>['__MACOSX','node_modules','desktop.ini','thumbs.db'].includes(x)||x.startsWith('.')&&x!=='.output'&&x!=='.well-known'||/\.(pem|key|p12|sqlite3?)$/i.test(x));
const validFile=p=>safe(p)&&!excluded(p);
const id=()=>crypto.randomUUID().replaceAll('-','');
const key=(i,p)=>`file:${i}:${p}`;
const metaKey=i=>`site:${i}`;
const asPublic=(row,env)=>({id:row.id,name:row.name,size:row.size,created:row.created,expires:row.expires,spa:row.spa,url:env.SITE_URL_TEMPLATE?env.SITE_URL_TEMPLATE.replace('{id}',row.id).replace(/\/$/,'')+'/':env.CONTENT_BASE.replace(/\/$/,'')+'/s/'+row.id+'/'});
const active=row=>row&&Date.parse(row.expires)>Date.now();
async function metadata(kv,i){return ID.test(i)?await kv.get(metaKey(i),'json'):null}
async function unzip(buf){
 const a=new Uint8Array(buf),v=new DataView(buf);let end=-1;
 for(let i=a.length-22;i>=Math.max(0,a.length-65557);i--){if(v.getUint32(i,true)===0x06054b50&&i+22+v.getUint16(i+20,true)===a.length){end=i;break}}
 if(end<0)throw Error('ZIPを展開できませんでした。');
 const count=v.getUint16(end+10,true),size=v.getUint32(end+12,true),offset=v.getUint32(end+16,true);
 if(v.getUint16(end+4,true)||v.getUint16(end+6,true)||count===65535||offset+size>end)throw Error('分割ZIP・ZIP64には対応していません。');
 if(count>10000)throw Error('ZIP内のファイル数が上限を超えています。');
 let pos=offset,total=0;const entries=[];const seen=new Set();const decoder=new TextDecoder('utf-8',{fatal:true});
 for(let i=0;i<count;i++){
  if(pos+46>a.length||v.getUint32(pos,true)!==0x02014b50)throw Error('ZIPの形式が正しくありません。');
  const flags=v.getUint16(pos+8,true),method=v.getUint16(pos+10,true),compressed=v.getUint32(pos+20,true),uncompressed=v.getUint32(pos+24,true),n=v.getUint16(pos+28,true),extra=v.getUint16(pos+30,true),comment=v.getUint16(pos+32,true),attr=v.getUint32(pos+38,true),local=v.getUint32(pos+42,true);
  if(pos+46+n+extra+comment>a.length)throw Error('ZIPの形式が正しくありません。');
  let p;try{p=decoder.decode(a.subarray(pos+46,pos+46+n))}catch{throw Error('ZIPのファイル名をUTF-8にしてください。')};pos+=46+n+extra+comment;
  if(p.endsWith('/'))continue;
  if(!safe(p))throw Error('ZIPに不正なファイルパスが含まれています。');if(excluded(p))continue;
  if(flags&1||((attr>>>16)&0xf000)===0xa000)throw Error('暗号化ZIP・シンボリックリンクには対応していません。');
  if(seen.has(p.toLowerCase()))throw Error('ZIPに重複するファイル名があります。');seen.add(p.toLowerCase());
  if(local+30>a.length||v.getUint32(local,true)!==0x04034b50)throw Error('ZIPの形式が正しくありません。');
  const start=local+30+v.getUint16(local+26,true)+v.getUint16(local+28,true);if(start+compressed>a.length)throw Error('ZIPの形式が正しくありません。');
  entries.push({p,method,compressed,uncompressed,start});
 }
 // Select the static output before inflating; ignore unrelated project source.
 const paths=new Set(entries.map(e=>e.p));const roots=[''];const top=new Set(entries.map(e=>e.p.split('/')[0]));if(top.size===1&&entries.every(e=>e.p.includes('/')))roots.push([...top][0]+'/');
 let root=null;const hasIndex=r=>paths.has(r+'index.html')||paths.has(r+'index.htm');
 for(const r of roots){for(const d of ['dist/','build/','out/','.output/public/','_site/','www/','site/','docs/','public/']){const droot=r+d;if(d==='public/'&&paths.has(r+'package.json'))continue;if(hasIndex(droot)){root=droot;break}const sub=[...paths].find(p=>p.startsWith(droot)&&/\/browser\/index\.html$/.test(p));if(sub){root=sub.slice(0,-'index.html'.length);break}}if(root!==null)break}
 if(root===null){for(const r of roots){if(hasIndex(r)&&!paths.has(r+'package.json')){root=r;break}}}
 if(root===null){for(const r of roots){const html=entries.filter(e=>e.p.startsWith(r)&&!e.p.slice(r.length).includes('/')&&/\.html?$/i.test(e.p));if(html.length===1&&!paths.has(r+'package.json')){root=r;break}}}
 if(root===null)throw Error('公開用HTMLが見つかりません。ビルド後のフォルダ（dist、build、outなど）をZIPにしてください。');
 const selected=entries.filter(e=>e.p.startsWith(root));if(selected.length>MAX_FILES)throw Error(`公開用ファイルは${MAX_FILES}個以下にしてください。`);
 const out=new Map();
 for(const e of selected){total+=e.uncompressed;if(total>MAX_EXPANDED||e.uncompressed>MAX_UPLOAD)throw Error('ZIP展開後の容量またはファイル容量が上限を超えています。');let bytes=a.slice(e.start,e.start+e.compressed);if(e.method===8){const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));const reader=stream.getReader();const chunks=[];let len=0;try{while(true){const {done,value}=await reader.read();if(done)break;len+=value.length;if(len>e.uncompressed)throw Error('ZIPの展開サイズが正しくありません。');chunks.push(value)}}finally{await reader.cancel().catch(()=>{})}bytes=new Uint8Array(len);let off=0;for(const c of chunks){bytes.set(c,off);off+=c.length}}else if(e.method!==0)throw Error('このZIP圧縮形式には対応していません。');if(bytes.length!==e.uncompressed)throw Error('ZIPの展開サイズが正しくありません。');out.set(e.p.slice(root.length),bytes)}
 // Do not silently publish a frontend whose bundled Python HTTP backend cannot run here.
 const decoderText=new TextDecoder();
 const pythonServer=[...out].some(([path,data])=>/^(?:server|app|main|wsgi|asgi|manage)\.py$/i.test(path)&&/(?:\bhttp\.server\b|\bThreadingHTTPServer\b|\bHTTPServer\b|\bflask\b|\bFastAPI\b|\bdjango\b|\buvicorn\b)/.test(decoderText.decode(data.slice(0,65536))));
 const backendCalls=[...out].some(([path,data])=>/\.(?:html?|m?js|ts|jsx|tsx)$/i.test(path)&&/(?:[\x22\x27\x60]\/api\/|fetch\s*\(\s*[\x22\x27\x60]\/api\/)/.test(decoderText.decode(data.slice(0,524288))));
 if(pythonServer&&backendCalls)throw Error('このZIPにはPythonで動くサーバーが含まれています。ログインやデータ保存などを利用するには、Pythonサーバーも別途デプロイする必要があります。');
 return out;
}
async function readLimited(req,limit){const rd=req.body?.getReader();if(!rd)throw Error('ファイルを選んでください。');const chunks=[];let total=0;try{while(true){const {done,value}=await rd.read();if(done)break;total+=value.length;if(total>limit)throw Error('ファイル容量が上限を超えています。');chunks.push(value)}}finally{await rd.cancel().catch(()=>{})}if(!total)throw Error('ファイルが空です。');const buf=new Uint8Array(total);let at=0;for(const c of chunks){buf.set(c,at);at+=c.length}return buf.buffer}
async function listRows(env){const rows=[];let cursor;do{const page=await env.SITES.list({prefix:'site:',limit:1000,...(cursor?{cursor}:{})});for(const k of page.keys){if(active(k.metadata))rows.push(k.metadata)}cursor=page.list_complete?null:page.cursor}while(cursor);return rows}
async function deleteRow(env,row){await env.SITES.delete(metaKey(row.id));for(let i=0;i<row.files.length;i+=12)await Promise.all(row.files.slice(i,i+12).map(p=>env.SITES.delete(key(row.id,p))))}
async function admin(req,env){const u=new URL(req.url);if(!u.pathname.startsWith('/api/')){if(req.method!=='GET'&&req.method!=='HEAD')return fail('許可されていない操作です。',405);const asset=await env.ASSETS.fetch(req);const headers=new Headers(asset.headers);headers.set('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");headers.set('X-Frame-Options','DENY');return new Response(asset.body,{status:asset.status,headers})}
 if(req.headers.get('X-Uploader-Request')!=='1'||(req.headers.get('Origin')&&req.headers.get('Origin')!==u.origin)||req.headers.get('Sec-Fetch-Site')==='cross-site')return fail('アップロード画面から操作してください。',403);
 const token=req.headers.get('X-Uploader-Owner')||'';
 if(!/^[a-f0-9]{64}$/.test(token))return fail('ページを開き直してください。',400);
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token));
 const owner=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
 if(u.pathname==='/api/sites'&&req.method==='GET'){const rows=await listRows(env);return json({sites:rows.filter(r=>r.owner===owner).sort((a,b)=>b.created.localeCompare(a.created)).map(r=>asPublic(r,env)),maxUpload:MAX_UPLOAD})}
 if(u.pathname==='/api/sites'&&req.method==='POST'){
  const name=(u.searchParams.get('name')||'').split(/[\\/]/).at(-1).slice(0,200),days=Number(u.searchParams.get('days')),spa=u.searchParams.get('spa')==='1';
  if(!/\.(html?|zip)$/i.test(name)||!Number.isInteger(days)||days<1||days>100)return fail('HTMLまたはZIPと、1〜100日の公開期間を指定してください。');
  if((await listRows(env)).length>=MAX_SITES)return fail('公開中のサイト数が上限に達しました。');
  let files;try{const body=await readLimited(req,MAX_UPLOAD);files=name.toLowerCase().endsWith('.zip')?await unzip(body):new Map([['index.html',new Uint8Array(body)]])}catch(e){return fail(e.message)}
  const names=[...files.keys()];const entry=names.includes('index.html')?'index.html':names.includes('index.htm')?'index.htm':names.find(p=>!p.includes('/')&&/\.html?$/i.test(p));if(!entry)return fail('公開用HTMLが見つかりません。');
  const ident=id(),created=new Date().toISOString(),expires=new Date(Date.now()+days*86400000).toISOString(),expiration=Math.floor(Date.parse(expires)/1000),size=[...files.values()].reduce((s,v)=>s+v.length,0),row={id:ident,name,size,created,expires,spa,entry,files:names,owner},written=[];
  try{for(const [p,bytes]of files){await env.SITES.put(key(ident,p),bytes,{expiration});written.push(p)}const {files:_,...summary}=row;await env.SITES.put(metaKey(ident),JSON.stringify(row),{expiration,metadata:summary});return json({site:asPublic(row,env)},201)}catch(e){console.error(e);await Promise.allSettled(written.map(p=>env.SITES.delete(key(ident,p))));return fail('サイトを保存できませんでした。',503)}
 }
 const match=u.pathname.match(/^\/api\/sites\/([a-f0-9]{32})$/);if(match&&req.method==='DELETE'){const row=await metadata(env.SITES,match[1]);if(!active(row)||row.owner!==owner)return fail('サイトが見つかりません。',404);await deleteRow(env,row);return json({deleted:true})}return fail('ページが見つかりません。',404)
}
const missing=(env)=>{let back='https://site-uploader.chilu.workers.dev/';try{const base=new URL(env?.ADMIN_BASE);if(base.protocol==='https:')back=base.origin+'/'}catch{}return new Response('<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>サイトが見つかりません</title><style>:root{color-scheme:dark;background:#1F2021;color:#fff}a{color:#A5CCF2}@media(prefers-color-scheme:light){:root{color-scheme:light;background:#fff;color:#1F2021}a{color:#2469A7}}</style><body style="font-family:Noto Sans JP,system-ui,sans-serif;margin:clamp(1.5rem,7vw,5rem)"><h1>サイトが見つかりません</h1><p>URLが間違っているか、公開期間が終了しています。</p><p><a href="' + back + '" style="text-decoration:underline;text-underline-offset:.2em">← サイトアップローダーに戻る</a></p></body></html>',{status:404,headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}})};
async function content(req,env){if(!['GET','HEAD'].includes(req.method))return new Response('Method not allowed',{status:405});if(req.headers.get('Service-Worker')==='script')return new Response('Service Worker registration is disabled.',{status:403});const u=new URL(req.url);let ident,path;
 if(env.SITE_URL_TEMPLATE){const tpl=new URL(env.SITE_URL_TEMPLATE.replace('{id}','siteid'));const host=tpl.hostname;const prefix=host.split('siteid')[0],suffix=host.split('siteid')[1];if(u.hostname.startsWith(prefix)&&u.hostname.endsWith(suffix)){const candidate=u.hostname.slice(prefix.length,u.hostname.length-suffix.length);if(ID.test(candidate)){ident=candidate;path=u.pathname.slice(1)}}}
 if(!ident){const m=u.pathname.match(/^\/s\/([a-f0-9]{32})(\/.*)?$/);if(m){ident=m[1];if(!m[2])return Response.redirect(u.origin+u.pathname+'/'+u.search,307);path=m[2].slice(1)}else{let ref;try{ref=new URL(req.headers.get('Referer'))}catch{return missing(env)}const r=ref.pathname.match(/^\/s\/([a-f0-9]{32})(\/|$)/);if(ref.origin===u.origin&&r)return Response.redirect(u.origin+'/s/'+r[1]+u.pathname+u.search,307);return missing(env)}}
 const row=await metadata(env.SITES,ident);if(!active(row))return missing(env);try{path=decodeURIComponent(path)}catch{return missing(env)}if(path&&!validFile(path.replace(/\/$/,'')))return missing(env);if(!path)path=row.entry;else if(path.endsWith('/'))path+='index.html';let data=await env.SITES.get(key(ident,path),'arrayBuffer');if(!data&&!path.split('/').at(-1).includes('.')){for(const suffix of ['.html','/index.html']){const candidate=path+suffix;data=await env.SITES.get(key(ident,candidate),'arrayBuffer');if(data){path=candidate;break}}}if(!data&&row.spa&&req.headers.get('Accept')?.includes('text/html')&&!path.split('/').at(-1).includes('.')){path=row.entry;data=await env.SITES.get(key(ident,path),'arrayBuffer')}if(!data)return missing(env);return new Response(req.method==='HEAD'?null:data,{headers:{'Content-Type':mime(path),'Content-Length':String(data.byteLength),'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin','Access-Control-Allow-Origin':'*','Permissions-Policy':'camera=(), microphone=(), geolocation=()'}})}
export default {async fetch(req,env){try{return env.MODE==='content'?await content(req,env):await admin(req,env)}catch(e){console.error(e);return fail('サーバーで処理できませんでした。',500)}}};
export {unzip,admin,content};
