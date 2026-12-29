import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import worker from '../cloudflare/worker.mjs';
import {verifyContent, verifyAdmin, verifyAll} from '../scripts/chilu-release-smoke.mjs';

const admin = 'https://site-uploader.chilu.dev';
const content = 'https://site-uploader-content.chilu.dev';
const types = {'/':'text/html','/app.js':'application/javascript','/style.css':'text/css','/favicon.svg':'image/svg+xml','/favicon-9a962838b5.svg':'image/svg+xml','/favicon-9a962838b5.ico':'image/x-icon','/apple-touch-icon-9a962838b5.png':'image/png','/favicon.ico':'image/x-icon','/apple-touch-icon.png':'image/png','/favicon-9a962838b5-16.png':'image/png','/favicon-9a962838b5-32.png':'image/png','/favicon-9a962838b5-64.png':'image/png','/favicon-9a962838b5-128.png':'image/png'};
for (const size of [16,32,64,128]) types['/favicon-3e256e4c7d-' + size + '.png'] = 'image/png';
const server = change => async (url, options) => {
  assert.equal(options.method,'GET');
  assert.equal(options.redirect,'error');
  const u = new URL(url);
  assert.ok([admin,content].includes(u.origin));
  let r;
  if (u.origin === content) {
    assert.ok(u.pathname === '/' || /^\/s\/[0-9a-f]{32}\/$/.test(u.pathname));
    r = await worker.fetch(new Request(url), { MODE:'content', ADMIN_BASE:admin+'/', CONTENT_BASE:content,
      SITES:{ async get() { return null; } } });
  } else {
    assert.ok(Object.hasOwn(types,u.pathname));
    const file = u.pathname === '/' ? '/index.html' : u.pathname;
    r = new Response(readFileSync(new URL('../web'+file,import.meta.url)),{headers:{'content-type':types[u.pathname]}});
  }
  return change ? change(u,r) : r;
};
test('content verification is independent of admin deployment and checks no writes',async()=>{
  const calls=[];
  await verifyContent(server((u,r)=>{calls.push(u);return r;}));
  assert.equal(calls.length,2);assert.ok(calls.every(u=>u.origin===content));
  assert.ok(calls.some(u=>/^\/s\/[0-9a-f]{32}\/$/.test(u.pathname)));
});
test('appropriate content 404 status and correct admin back link/bytes are required before admin deployment',async()=>{
  await assert.rejects(()=>verifyContent(server((u,r)=>new Response('missing',{status:200,headers:{'content-type':'text/html'}}))),/Unexpected deployed status/);
  await assert.rejects(()=>verifyContent(server((u,r)=>new Response('<a href="https://site-uploader.chilu.workers.dev/">back</a>',{status:404,headers:{'content-type':'text/html'}}))),/response bytes differ/);
  await assert.rejects(()=>verifyContent(server((u,r)=>new Response('<a href="'+admin+'/">back</a>',{status:404,headers:{'content-type':'text/html'}}))),/response bytes differ/);
  await assert.rejects(()=>verifyContent(server((u,r)=>u.pathname==='/'?r:new Response('KV failed',{status:500}))),/Unexpected deployed status/);
});
test('admin verification compares the exact build HTML, CSS, JS, and favicon bytes',async()=>{
  const calls=[];
  await verifyAll(server((u,r)=>{calls.push([u.origin,u.pathname+u.search]);return r;}));
  assert.equal(calls.length,19);
  assert.deepEqual(calls.filter(([origin])=>origin===admin).map(([,p])=>p),["/","/style.css","/app.js","/favicon-9a962838b5.svg","/favicon-9a962838b5.ico","/favicon-9a962838b5-16.png","/favicon-9a962838b5-32.png","/favicon-9a962838b5-64.png","/favicon-9a962838b5-128.png","/apple-touch-icon-9a962838b5.png","/favicon-3e256e4c7d-16.png","/favicon-3e256e4c7d-32.png","/favicon-3e256e4c7d-64.png","/favicon-3e256e4c7d-128.png","/favicon.svg","/favicon.ico","/apple-touch-icon.png"]);
});
test('old admin content with the expected title, or stale JS/CSS/favicon, never passes',async()=>{
  for (const path of Object.keys(types)) {
    const body=path==='/'?'<title>サイトアップローダー</title>':path==='/favicon.svg'?'<svg></svg>':'old build';
    await assert.rejects(()=>verifyAdmin(server((u,r)=>u.pathname===path?new Response(body,{headers:{'content-type':types[path]}}):r)),/response bytes differ/);
  }
});

test('admin verification rejects HTML or wrong MIME served as any compatibility favicon',async()=>{
  for(const path of Object.keys(types).filter(path=>path.endsWith('.png')||path.endsWith('.ico'))){
    await assert.rejects(()=>verifyAdmin(server((u,r)=>u.pathname===path?new Response('not an image',{headers:{'content-type':'text/html'}}):r)),/Unexpected deployed status\/content type/);
  }
});
test('canonical generated home has one visible text-only main H1, no app logo or global navigation',()=>{
  const home = readFileSync(new URL('../web/index.html',import.meta.url),'utf8');
  assert.equal((home.match(/<h1\b/g)||[]).length,1);
  assert.match(home,/<main class="uploader-shell">\s*<h1 class="mb-6 text-2xl font-semibold tracking-tight">サイトアップローダー<\/h1>/);
  assert.equal(/<h1[^>]*>[^<]*<(?:img|svg)\b/.test(home),false);
  assert.equal(/<(?:header|nav)\b/.test(home),false);
  assert.match(home,/<link rel="icon" type="image\/svg\+xml" href="\/favicon-9a962838b5.svg"\/?>/);
});


test('fingerprinted icons are the current SVG and exact conventional aliases, with expected raster dimensions',()=>{
  const get=name=>readFileSync(new URL('../web/'+name,import.meta.url));
  const svg=get('favicon.svg'), revision=createHash('sha256').update(svg).digest('hex').slice(0,10);
  assert.equal(revision,'9a962838b5');
  assert.match(svg.toString(),/<path class="upload-arrow" fill="#66A2DE"/);
  assert.match(svg.toString(),/<path class="ink" fill="#FFFFFF"/);
  assert.deepEqual(svg,get('favicon-'+revision+'.svg'));
  assert.deepEqual(get('favicon.ico'),get('favicon-'+revision+'.ico'));
  assert.deepEqual(get('apple-touch-icon.png'),get('apple-touch-icon-'+revision+'.png'));
  for(const [name,size] of [[...['apple-touch-icon-'+revision+'.png',180]],...[16,32,64,128].map(n=>['favicon-'+revision+'-'+n+'.png',n])]){
    const data=get(name);
    assert.equal(data.readUInt32BE(16),size);
    assert.equal(data.readUInt32BE(20),size);
  }
  const ico=get('favicon.ico');
  assert.equal(ico.readUInt16LE(4),3);
  assert.deepEqual(Array.from({length:3},(_,i)=>[ico[6+16*i],ico[7+16*i]]).sort((a,b)=>a[0]-b[0]),[[16,16],[32,32],[48,48]]);
});
