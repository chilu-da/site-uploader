import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {targets,verifyAdminConfig} from '../scripts/chilu-admin-update-guard.mjs';

const source=readFileSync(new URL('../scripts/chilu-admin-update-guard.mjs',import.meta.url),'utf8');
const actualHash='1450b2c47da500eb236b1af62f412dcd2dd5e09f52fbf011eeaa72b489b434b2';
const mockKey='synthetic_provider_only';
const mockHash=createHash('sha256').update(JSON.stringify([mockKey])).digest('hex');
assert.equal(source.split(actualHash).length,2);
// Preserve the real pin without exposing the provider's opaque metadata key.
// The in-memory test module substitutes only its fixture hash and skips CLI startup.
const fixtureSource=source.replace(actualHash,mockHash)
  .replace("if(process.argv[1]&&fileURLToPath(import.meta.url)===resolve(process.argv[1])) {","if(false) {");
assert.notEqual(fixtureSource,source);
const {verifyExistingUploader}=await import('data:text/javascript;base64,'+Buffer.from(fixtureSource).toString('base64'));
const account='7f8c51064926b430c21ea0198dd7782b';
const zone='acf425b3fd4eca77ab7871dc6b473ad7';
const kv='b9d326d20dda4b45a7cd8633e478784a';
const prefix='/client/v4/accounts/'+account, zprefix='/client/v4/zones/'+zone;
const nextAdmin='11111111-2222-4333-8444-555555555555';
const env={
  GITHUB_REF:'refs/heads/main',GITHUB_REPOSITORY:'chilu-da/site-uploader',RELEASE_OPERATION:'admin-update-check',
  DESTINATION_ACCOUNT_ID:account,DESTINATION_STORAGE_ID:kv,VERIFIED_ACCOUNT_ID:account,VERIFIED_STORAGE_ID:kv,
  VERIFIED_STORAGE_NAME:'site-uploader-sites',VERIFIED_ADMIN_WORKER_ID:targets[0].id,VERIFIED_CONTENT_WORKER_ID:targets[1].id,
  VERIFIED_ZONE_IDS:zone,CLOUDFLARE_API_TOKEN:'synthetic-token',
};
const domain=t=>({id:t.domainId,hostname:t.host,service:t.name,zone_id:zone,zone_name:'chilu.dev',environment:'production',enabled:true,previews_enabled:false});
const worker=t=>({id:t.id,name:t.name,subdomain:{enabled:false,previews_enabled:false},
  references:{domains:[{id:t.domainId,hostname:t.host,zone_id:zone,zone_name:'chilu.dev'}],dispatch_namespace_outbounds:[],durable_objects:[],queues:[],workers:[]}});
const dns=t=>({id:t.dnsId,name:t.host,type:'AAAA',content:'100::',proxied:true,proxiable:true,ttl:1,meta:{read_only:true,[mockKey]:'opaque fixture'}});
const bindings=t=>({bindings:[{name:'SITES',type:'kv_namespace',namespace_id:kv},{name:'MODE',type:'plain_text',text:t.role},
  {name:'CONTENT_BASE',type:'plain_text',text:'https://site-uploader-content.chilu.dev'},
  {name:'ADMIN_BASE',type:'plain_text',text:'https://site-uploader.chilu.dev/'},
  ...(t.role==='admin'?[{name:'ASSETS',type:'assets'}]:[])]});
const deployment=t=>({deployments:[{versions:[{version_id:t.version,percentage:100}]}]});
function setup(){
 const replies=new Map();
 const add=(key,result,paginated=false,workers=false)=>{
  const b={success:true,result,errors:workers?null:[],messages:workers?null:[]};
  if(paginated)b.result_info={page:1,per_page:100,count:result.length,total_count:result.length,...(workers?{}:{total_pages:1})};
  replies.set(key,b);
 };
 add('/client/v4/zones?account.id='+account+'&page=1&per_page=50',[{id:zone,name:'chilu.dev',status:'active',account:{id:account}}],true);
 add(prefix+'/storage/kv/namespaces/'+kv,{id:kv,title:'site-uploader-sites'});
 add(prefix+'/workers/workers?page=1&per_page=100',targets.map(worker),true,true);
 add(zprefix+'/workers/routes',[]);
 for(const t of targets){
  add(prefix+'/workers/domains?hostname='+t.host,[domain(t)],true,true);
  add(prefix+'/workers/domains?service='+t.name,[domain(t)],true,true);
  add(prefix+'/workers/domains/'+t.domainId,domain(t),false,true);
  add(prefix+'/workers/workers/'+t.id,worker(t),false,true);
  add(prefix+'/workers/scripts/'+t.name+'/settings',bindings(t));
  add(zprefix+'/dns_records?name.exact='+t.host+'&page=1&per_page=100',[dns(t)],true);
  add(zprefix+'/dns_records/'+t.dnsId,dns(t));
  add(prefix+'/workers/scripts/'+t.name+'/deployments',deployment(t));
 }
 const calls=[];const fetch=async(url,init)=>{
  assert.equal(init.method,'GET');assert.equal(init.redirect,'error');assert.equal(init.headers.Authorization,'Bearer synthetic-token');
  const u=new URL(url);assert.equal(u.origin,'https://api.cloudflare.com');
  const key=u.pathname+u.search;calls.push(key);assert.ok(replies.has(key),'unknown endpoint '+key);
  return {ok:true,status:200,json:async()=>structuredClone(replies.get(key))};
 };
 return {replies,calls,fetch,env:{...env}};
}
const admin=targets[0],content=targets[1];
const paths={
 zones:'/client/v4/zones?account.id='+account+'&page=1&per_page=50',kv:prefix+'/storage/kv/namespaces/'+kv,inventory:prefix+'/workers/workers?page=1&per_page=100',routes:zprefix+'/workers/routes',
 host:t=>prefix+'/workers/domains?hostname='+t.host,alias:t=>prefix+'/workers/domains?service='+t.name,domain:t=>prefix+'/workers/domains/'+t.domainId,
 worker:t=>prefix+'/workers/workers/'+t.id,bindings:t=>prefix+'/workers/scripts/'+t.name+'/settings',
 dns:t=>zprefix+'/dns_records?name.exact='+t.host+'&page=1&per_page=100',direct:t=>zprefix+'/dns_records/'+t.dnsId,deploy:t=>prefix+'/workers/scripts/'+t.name+'/deployments',
};
test('exact existing admin and content verified with GET only in read and post-update modes',async()=>{
 const f=setup();
 assert.deepEqual(await verifyExistingUploader(f.env,f.fetch),{admin:admin.version,content:content.version});
 assert.ok(f.calls.includes(paths.deploy(content)));assert.equal(f.calls.length,20);
 f.env.RELEASE_OPERATION='admin-update';f.env.UPLOADER_EXPECTED_VERSION=nextAdmin;
 f.replies.get(paths.deploy(admin)).result.deployments[0].versions[0].version_id=nextAdmin;
 assert.deepEqual(await verifyExistingUploader(f.env,f.fetch,'after'),{admin:nextAdmin,content:content.version});
});
for(const [name,change] of [
 ['wrong account',f=>f.env.DESTINATION_ACCOUNT_ID='1'.repeat(32)],
 ['wrong KV',f=>f.env.DESTINATION_STORAGE_ID='2'.repeat(32)],
 ['zone pin absent',f=>f.env.VERIFIED_ZONE_IDS=''],
 ['wrong branch',f=>f.env.GITHUB_REF='refs/heads/other'],
 ['wrong repository',f=>f.env.GITHUB_REPOSITORY='chilu-da/other'],
 ['wrong operation',f=>f.env.RELEASE_OPERATION='publish'],
 ['NEW admin ID',f=>f.env.VERIFIED_ADMIN_WORKER_ID='NEW'],
 ['wrong content ID pin',f=>f.env.VERIFIED_CONTENT_WORKER_ID=admin.id],
 ['extra zone',f=>{const b=f.replies.get(paths.zones);b.result.push({id:'1'.repeat(32),name:'other',account:{id:account}});b.result_info.count=b.result_info.total_count=2;}],
 ['another KV title',f=>f.replies.get(paths.kv).result.title='other'],
 ['pagination truncation',f=>f.replies.get(paths.inventory).result_info.total_count=999],
 ['pagination unknown cursor',f=>f.replies.get(paths.inventory).result_info.next_cursor='extra'],
 ['normal route collisions',f=>f.replies.get(paths.routes).result=[{pattern:'*.chilu.dev/*',script:'other'}]],
 ['normal route malformed',f=>f.replies.get(paths.routes).result=[{pattern:'not a host/invalid',script:'other'}]],
 ['ordinary route to content',f=>f.replies.get(paths.routes).result=[{pattern:'other.example/*',script:content.name}]],
 ['wrong domain ID',f=>f.replies.get(paths.host(admin)).result[0].id='1'.repeat(32)],
 ['wrong domain zone name',f=>f.replies.get(paths.host(content)).result[0].zone_name='other.dev'],
 ['extra content alias',f=>{const b=f.replies.get(paths.alias(content));b.result.push(domain(content));b.result_info.count=b.result_info.total_count=2;}],
 ['wrong direct domain',f=>f.replies.get(paths.domain(admin)).result.service=content.name],
 ['foreign direct worker',f=>f.replies.get(paths.worker(content)).result.id=admin.id],
 ['Worker dependencies',f=>f.replies.get(paths.worker(admin)).result.references.queues=[{id:'extra'}]],
 ['preview on',f=>f.replies.get(paths.worker(content)).result.subdomain.previews_enabled=true],
 ['unknown binding',f=>f.replies.get(paths.bindings(admin)).result.bindings.push({name:'OTHER',type:'secret_text'})],
 ['wrong content MODE',f=>f.replies.get(paths.bindings(content)).result.bindings.find(x=>x.name==='MODE').text='admin'],
 ['wrong content base',f=>f.replies.get(paths.bindings(admin)).result.bindings.find(x=>x.name==='CONTENT_BASE').text='https://other.invalid'],
 ['DNS ID mismatch',f=>f.replies.get(paths.dns(admin)).result[0].id='1'.repeat(32)],
 ['DNS unexpected AAAA',f=>f.replies.get(paths.dns(admin)).result[0].content='2001:db8::1'],
 ['DNS ordinary type',f=>f.replies.get(paths.dns(content)).result[0].type='CNAME'],
 ['DNS proxy false',f=>f.replies.get(paths.dns(admin)).result[0].proxied=false],
 ['DNS proxiable false',f=>f.replies.get(paths.dns(content)).result[0].proxiable=false],
 ['DNS metadata absent',f=>delete f.replies.get(paths.dns(admin)).result[0].meta],
 ['DNS metadata read_only false',f=>f.replies.get(paths.dns(admin)).result[0].meta.read_only=false],
 ['DNS metadata wrong unknown key',f=>f.replies.get(paths.dns(admin)).result[0].meta={read_only:true,other:'x'}],
 ['DNS metadata wrong type',f=>f.replies.get(paths.dns(content)).result[0].meta[mockKey]=true],
 ['DNS metadata extra key',f=>f.replies.get(paths.dns(content)).result[0].meta.extra='x'],
 ['DNS direct identity mismatch',f=>f.replies.get(paths.direct(content)).result.id=admin.dnsId],
 ['DNS direct opaque value mismatch',f=>f.replies.get(paths.direct(admin)).result.meta[mockKey]='changed'],
 ['DNS locked unexpected',f=>f.replies.get(paths.dns(admin)).result[0].locked=false],
 ['content revision changed',f=>f.replies.get(paths.deploy(content)).result.deployments[0].versions[0].version_id=nextAdmin],
 ['admin prior revision changed',f=>f.replies.get(paths.deploy(admin)).result.deployments[0].versions[0].version_id=nextAdmin],
 ['retired approved admin revision no longer active',f=>f.replies.get(paths.deploy(admin)).result.deployments[0].versions[0].version_id='576704da-c8a8-4d99-8f85-93afd1096059'],
 ['partial traffic',f=>f.replies.get(paths.deploy(content)).result.deployments[0].versions[0].percentage=50],
 ['API conventional null errors',f=>f.replies.get(paths.dns(admin)).errors=null],
 ['API invalid success',f=>f.replies.get(paths.domain(content)).success=false],
]){
 test('rejects '+name,async()=>{const f=setup();change(f);await assert.rejects(()=>verifyExistingUploader(f.env,f.fetch),/Verified Uploader update guard failed/);});
}
test('post-update requires a new admin revision and the exact previous content revision',async()=>{
 const f=setup();f.env.RELEASE_OPERATION='admin-update';
 await assert.rejects(()=>verifyExistingUploader(f.env,f.fetch,'after'),/expected new admin deployment version/);
 f.env.UPLOADER_EXPECTED_VERSION=nextAdmin;
 await assert.rejects(()=>verifyExistingUploader(f.env,f.fetch,'after'),/active pinned deployment admin/);
 f.replies.get(paths.deploy(admin)).result.deployments[0].versions[0].version_id=nextAdmin;
 f.replies.get(paths.deploy(content)).result.deployments[0].versions[0].version_id=nextAdmin;
 await assert.rejects(()=>verifyExistingUploader(f.env,f.fetch,'after'),/active pinned deployment content/);
});
test('read-only check cannot enter post-update phase',async()=>{
 const f=setup();await assert.rejects(()=>verifyExistingUploader(f.env,f.fetch,'after'),/fixed operation/);assert.equal(f.calls.length,0);
});
const config=()=>({name:'site-uploader',main:'worker.mjs',compatibility_date:'2026-12-16',workers_dev:false,preview_urls:false,
  kv_namespaces:[{binding:'SITES',id:kv}],vars:{MODE:'admin',CONTENT_BASE:'https://site-uploader-content.chilu.dev',ADMIN_BASE:'https://site-uploader.chilu.dev/'},
  observability:{enabled:true},routes:[{pattern:'site-uploader.chilu.dev',custom_domain:true}],assets:{directory:'../web',binding:'ASSETS',run_worker_first:true},account_id:account});
test('only generated fixed admin config is accepted',()=>{
 verifyAdminConfig(config(),env);
 for(const mod of [c=>c.name=content.name,c=>c.account_id='1'.repeat(32),c=>c.kv_namespaces[0].id='1'.repeat(32),c=>c.routes[0].pattern=content.host,
  c=>c.workers_dev=true,c=>c.preview_urls=true,c=>c.vars.MODE='content',c=>c.vars.OTHER='extra',c=>c.assets.binding='OTHER',c=>c.routes.push({pattern:content.host,custom_domain:true})]){
  const c=config();mod(c);assert.throws(()=>verifyAdminConfig(c,env),/differs from reviewed destination/);
 }
});
test('workflow preserves first publication and performs exactly one existing admin update, no content deployment or mutation',()=>{
 const workflow=readFileSync(new URL('../.github/workflows/deploy-chilu-dev.yml',import.meta.url),'utf8');
 const parts=workflow.split('\n  update-admin:');assert.equal(parts.length,2);
 const [initial,update]=parts;
 assert.match(initial,/options: \[preflight, publish, admin-update-check, admin-update\]/);
 assert.match(initial,/if: github.ref == 'refs\/heads\/main' && \(inputs.operation == 'preflight' \|\| inputs.operation == 'publish'\)/);
 assert.match(update,/if: github.repository == 'chilu-da\/site-uploader'.*inputs.operation == 'admin-update-check'/);
 assert.equal((update.match(/--keep-vars/g)||[]).length,1);
 assert.equal((update.match(/--dry-run/g)||[]).length,1);
 assert.equal((update.match(/node scripts\/chilu-admin-update-guard\.mjs before/g)||[]).length,2);
 assert.equal((update.match(/node scripts\/chilu-admin-update-guard\.mjs after/g)||[]).length,1);
 assert.match(update,/wrangler@4\.171\.0 deploy --config cloudflare\/wrangler\.admin\.json --keep-vars/);
 assert.doesNotMatch(update,/deploy --config cloudflare\/wrangler\.content\.json|curl|kv key|dns_records.*(?:POST|PUT|DELETE)/);
 assert.equal((update.match(/if: inputs.operation == 'admin-update'/g)||[]).length,2);
 assert.match(update,/chilu-release-smoke\.mjs all/);
 assert.match(update,/UPLOADER_EXPECTED_VERSION="\$version" node scripts\/chilu-admin-update-guard\.mjs after/);
 assert.match(update,/ids.length!==1/);
 assert.ok(update.indexOf('guard.mjs before')<update.indexOf('--dry-run'));
 assert.ok(update.lastIndexOf('guard.mjs before')<update.indexOf('--keep-vars'));
 assert.ok(update.indexOf('--keep-vars')<update.indexOf('guard.mjs after'));
});
