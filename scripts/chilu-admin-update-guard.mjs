import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
const account='7f8c51064926b430c21ea0198dd7782b';
const zone='acf425b3fd4eca77ab7871dc6b473ad7';
const kv='b9d326d20dda4b45a7cd8633e478784a';
export const targets=[
  {name:'site-uploader',host:'site-uploader.chilu.dev',id:'76be46e00d9149fc8b881ce7ac78e7c2',role:'admin',domainId:'7b90c688effa96da23fe20e2a305b9181371154a',dnsId:'fd003f23a4c59ccdf565bb4f9ab06755',version:'1dfc5505-37a3-417e-8e9e-427e8d21c6b3'},
  {name:'site-uploader-content',host:'site-uploader-content.chilu.dev',id:'117dd227e1c241a9be446cefc7a998a9',role:'content',domainId:'816576bf0e172bdba4f42b7b3294aff1a4694d44',dnsId:'ead469f823d181a2e44d4c617a40ce05',version:'d01b1701-4bf1-41bd-a762-5704c41c414f'},
];
export async function verifyExistingUploader(env, fetchImpl=fetch, phase='before') {
const check=(b,label)=>{ if (!b) throw new Error('Verified Uploader update guard failed: '+label); };
const id32=s=>typeof s==='string'&&/^[0-9a-f]{32}$/.test(s)&&/[1-9a-f]/.test(s);
const uuid=s=>typeof s==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(s);
const plain=v=>v&&typeof v==='object'&&!Array.isArray(v);
const api='/accounts/'+account, zones='/zones/'+zone;
const sha=v=>createHash('sha256').update(v).digest('hex');
check(['before','after'].includes(phase) &&
  (env.RELEASE_OPERATION==='admin-update' || (env.RELEASE_OPERATION==='admin-update-check' && phase==='before')) &&
  env.GITHUB_REPOSITORY==='chilu-da/site-uploader' && env.GITHUB_REF==='refs/heads/main' &&
  env.DESTINATION_ACCOUNT_ID===account && env.DESTINATION_STORAGE_ID===kv, 'fixed operation/repository/destination');
check(phase==='before'||(uuid(env.UPLOADER_EXPECTED_VERSION)&&env.UPLOADER_EXPECTED_VERSION!==targets[0].version),'expected new admin deployment version');
check(env.CLOUDFLARE_API_TOKEN&&env.VERIFIED_ACCOUNT_ID===account&&env.VERIFIED_STORAGE_ID===kv&&
  env.VERIFIED_STORAGE_NAME==='site-uploader-sites'&&env.VERIFIED_ADMIN_WORKER_ID===targets[0].id&&
  env.VERIFIED_CONTENT_WORKER_ID===targets[1].id&&env.VERIFIED_ZONE_IDS===zone,'fixed independent pins');
const enc=s=>encodeURIComponent(s);
const normalize=v=>plain(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,normalize(v[k])])):Array.isArray(v)?v.map(normalize):v;
const eq=(a,b)=>JSON.stringify(normalize(a))===JSON.stringify(normalize(b));
async function read(path,label,workersFamily=false) {
  const res=await fetchImpl('https://api.cloudflare.com/client/v4'+path,{
    method:'GET',headers:{Authorization:'Bearer '+env.CLOUDFLARE_API_TOKEN},redirect:'error',signal:AbortSignal.timeout(12000)});
  const body=await res.json().catch(()=>null);
  check(res.ok===true&&body?.success===true&&Object.hasOwn(body,'result')&&
    ((Array.isArray(body.errors)&&body.errors.length===0)||(workersFamily&&body.errors===null&&body.messages===null)),label+' HTTP '+res.status);
  return body;
}
async function list(path,label,workersFamily=false,paged=true) {
  const body=await read(path,label,workersFamily),r=body.result,m=body.result_info;
  check(Array.isArray(r),label+' result');
  if (paged||m!==undefined) {
    const compact=workersFamily&&body.errors===null&&body.messages===null&&m&&!Object.hasOwn(m,'total_pages');
    check(plain(m)&&Object.keys(m).every(k=>['page','per_page','count','total_count','total_pages','cursor','prev_cursor'].includes(k))&&
      m.page===1&&m.count===r.length&&m.total_count===r.length&&Number.isSafeInteger(m.per_page)&&
      m.per_page>=((compact&&!r.length)?0:Math.max(1,r.length))&&
      (compact||m.total_pages===1||(!r.length&&m.total_pages===0))&&
      [m.cursor,m.prev_cursor].every(v=>v==null||v===''),label+' complete page');
  }
  return r;
}
const zoneRows=await list('/zones?account.id='+account+'&page=1&per_page=50','all zones');
check(zoneRows.length===1&&zoneRows[0].id===zone&&zoneRows[0].name==='chilu.dev'&&
  zoneRows[0].status==='active'&&zoneRows[0].account?.id===account,'active fixed zone');
const storage=(await read(api+'/storage/kv/namespaces/'+kv,'KV metadata')).result;
check(storage?.id===kv&&storage?.title==='site-uploader-sites','fixed KV');
const inventory=await list(api+'/workers/workers?page=1&per_page=100','complete Workers inventory',true);
check(inventory.every(w=>id32(w?.id)&&typeof w.name==='string'&&w.name===w.name.trim()&&w.name.length>0)&&
  new Set(inventory.map(w=>w.id)).size===inventory.length&&new Set(inventory.map(w=>w.name.toLowerCase())).size===inventory.length,'Worker uniqueness');
const routes=await list(zones+'/workers/routes','normal routes',false,false);
for(const route of routes) {
 check(typeof route?.pattern==='string'&&route.pattern&&(route.script==null||typeof route.script==='string'),'normal route shape');
 const host=route.pattern.replace(/^https?:\/\//i,'').split('/')[0].toLowerCase();
 check(/^(?:\*|\*?\.?[a-z0-9-]+(?:\.[a-z0-9-]+)*)$/.test(host),'normal route hostname');
 check(!targets.some(t=>route.script?.toLowerCase()===t.name||host===t.host||(host.startsWith('*')&&t.host.endsWith(host.slice(1)))),'route collisions');
}
const deps=['dispatch_namespace_outbounds','durable_objects','queues','workers'];
const refProof=(worker,t,domain)=>worker?.id===t.id&&worker?.name===t.name&&worker?.subdomain?.enabled===false&&worker?.subdomain?.previews_enabled===false&&
  deps.every(k=>Array.isArray(worker.references?.[k])&&worker.references[k].length===0)&&
  Array.isArray(worker.references?.domains)&&worker.references.domains.length===1&&
  worker.references.domains[0].id===domain.id&&worker.references.domains[0].hostname===t.host&&
  worker.references.domains[0].zone_id===zone&&worker.references.domains[0].zone_name==='chilu.dev';
const validDomain=(d,t)=>d?.id===t.domainId&&d.hostname===t.host&&d.service===t.name&&d.zone_id===zone&&d.zone_name==='chilu.dev'&&
  d.environment==='production'&&d.enabled===true&&d.previews_enabled===false;
const versions={};
for(const t of targets){
  const host=await list(api+'/workers/domains?hostname='+enc(t.host),'hostname '+t.role,true);
  const alias=await list(api+'/workers/domains?service='+enc(t.name),'aliases '+t.role,true);
  check(host.length===1&&alias.length===1&&validDomain(host[0],t)&&validDomain(alias[0],t)&&alias[0].id===host[0].id,'domain list '+t.role);
  const d=host[0], direct=(await read(api+'/workers/domains/'+enc(d.id),'direct domain '+t.role,true)).result;
  check(validDomain(direct,t)&&direct.id===d.id,'direct domain '+t.role);
  const workers=inventory.filter(w=>w.name===t.name&&w.id===t.id);
  const wd=(await read(api+'/workers/workers/'+t.id,'direct worker '+t.role,true)).result;
  check(workers.length===1&&refProof(workers[0],t,d)&&refProof(wd,t,d),'Worker refs '+t.role);
  const settings=(await read(api+'/workers/scripts/'+t.name+'/settings','bindings '+t.role)).result;
  const b=settings?.bindings;
  const bindingsOk=Array.isArray(b)&&b.length===(t.role==='admin'?5:4)&&new Set(b.map(x=>x.name)).size===b.length&&
    b.some(x=>x.name==='SITES'&&x.type==='kv_namespace'&&x.namespace_id===kv)&&
    b.some(x=>x.name==='MODE'&&x.type==='plain_text'&&x.text===t.role)&&
    b.some(x=>x.name==='CONTENT_BASE'&&x.type==='plain_text'&&x.text==='https://site-uploader-content.chilu.dev')&&
    b.some(x=>x.name==='ADMIN_BASE'&&x.type==='plain_text'&&x.text==='https://site-uploader.chilu.dev/')&&
    (t.role==='content'||b.some(x=>x.name==='ASSETS'&&x.type==='assets'));
  check(bindingsOk,'exact existing bindings '+t.role);
  const recs=await list(zones+'/dns_records?name.exact='+enc(t.host)+'&page=1&per_page=100','DNS exact '+t.role);
  check(recs.length===1&&recs[0]?.id===t.dnsId,'one exact pinned hostname DNS record '+t.role);
  const rec=recs[0],rd=(await read(zones+'/dns_records/'+rec.id,'DNS direct '+t.role)).result;
  const meta=rec.meta;
  const unknown=plain(meta)?Object.keys(meta).filter(k=>k!=='read_only').sort():[];
  const noRoutingMeta=unknown.every(k=>!['dead_glue','is_glue','shadowed_by','shadowed_records_count'].includes(k));
  const fields=['id','name','type','content','proxied','proxiable','ttl','locked'];
  const dnsCore=rec.name===t.host&&rec.type==='AAAA'&&rec.content==='100::'&&rec.proxied===true&&rec.proxiable===true&&rec.ttl===1&&
    plain(rd)&&fields.every(k=>rd[k]===rec[k])&&!Object.hasOwn(rec,'locked')&&!Object.hasOwn(rd,'locked');
  // Exactly the two provider metadata keys observed on both records, including
  // read_only=true and one opaque string key. No values or unknown names logged.
  check(dnsCore&&plain(meta)&&meta.read_only===true&&Object.keys(meta).length===2&&
    unknown.length===1&&sha(JSON.stringify(unknown))==='1450b2c47da500eb236b1af62f412dcd2dd5e09f52fbf011eeaa72b489b434b2'&&
    noRoutingMeta&&typeof meta[unknown[0]]==='string'&&eq(meta,rd.meta),'exact provider-managed DNS record '+t.role);
  const deployment=(await read(api+'/workers/scripts/'+t.name+'/deployments','active deployment '+t.role)).result;
  const active=deployment?.deployments?.[0];
  const version=active?.versions?.length===1&&active.versions[0].percentage===100&&uuid(active.versions[0].version_id)?active.versions[0].version_id:null;
  check(version&&(t.role==='content'||phase==='before'?version===t.version:version===env.UPLOADER_EXPECTED_VERSION),'active pinned deployment '+t.role);
  versions[t.role]=version;
}
return versions;
}
export function verifyAdminConfig(cfg, env) {
  const fail=()=>{throw new Error('Generated Uploader admin deployment config differs from reviewed destination');};
  const expected={MODE:'admin',CONTENT_BASE:'https://site-uploader-content.chilu.dev',ADMIN_BASE:'https://site-uploader.chilu.dev/'};
  if (cfg?.name!=='site-uploader'||cfg?.account_id!==account||env.DESTINATION_ACCOUNT_ID!==account||
      env.DESTINATION_STORAGE_ID!==kv||cfg.main!=='worker.mjs'||cfg.workers_dev!==false||cfg.preview_urls!==false||
      cfg.compatibility_date!=='2026-12-16'||cfg.routes?.length!==1||cfg.routes[0].pattern!=='site-uploader.chilu.dev'||
      cfg.routes[0].custom_domain!==true||Object.keys(cfg.routes[0]).length!==2||
      cfg.kv_namespaces?.length!==1||cfg.kv_namespaces[0].binding!=='SITES'||cfg.kv_namespaces[0].id!==kv||
      Object.keys(cfg.kv_namespaces[0]).length!==2||cfg.assets?.directory!=='../web'||cfg.assets.binding!=='ASSETS'||
      cfg.assets.run_worker_first!==true||Object.keys(cfg.assets).length!==3||
      JSON.stringify(Object.keys(cfg.vars||{}).sort())!==JSON.stringify(Object.keys(expected).sort())||
      Object.keys(expected).some(k=>cfg.vars[k]!==expected[k])||cfg.observability?.enabled!==true||Object.keys(cfg.observability).length!==1||
      Object.keys(cfg).some(k=>!['name','main','compatibility_date','workers_dev','preview_urls','kv_namespaces','vars','observability','routes','assets','account_id'].includes(k))) fail();
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===resolve(process.argv[1])) {
 const phase=process.argv[2];
 if(phase==='config') {
  const {readFileSync}=await import('node:fs');
  verifyAdminConfig(JSON.parse(readFileSync(new URL('../cloudflare/wrangler.admin.json',import.meta.url),'utf8')),process.env);
  console.log('Verified same admin destination configuration');
 } else {
  const versions=await verifyExistingUploader(process.env,fetch,phase);
  console.log('Verified pinned admin and read-only content identities/active deployments ('+phase+'): '+JSON.stringify(versions));
 }
}
