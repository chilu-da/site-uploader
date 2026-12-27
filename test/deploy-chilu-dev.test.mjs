import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// Keep existing first-publication logic under precisely its original test suite.
const wholeWorkflow = readFileSync(new URL('../.github/workflows/deploy-chilu-dev.yml', import.meta.url), 'utf8');
const workflow = wholeWorkflow.split('\n  update-admin:')[0];
assert.match(workflow,/if: github.ref == 'refs\/heads\/main' && \(inputs.operation == 'preflight' \|\| inputs.operation == 'publish'\)/);
const script = workflow.match(/cat > "\$RUNNER_TEMP\/chilu-deploy-preflight\.mjs" <<'JS'\n([\s\S]*?)\n {10}JS/);
assert.ok(script, 'Extract the actual preflight shell heredoc');
const program = script[1].split('\n').map(line => line.slice(10)).join('\n')
  .replace(/^import \{ writeFileSync \} from 'node:fs';\n/, '');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const preflight = new AsyncFunction('process', 'fetch', 'writeFileSync', program);

const ACCOUNT = '1'.repeat(32);
const STORAGE = '2'.repeat(32);
const ZONE = '3'.repeat(32);
const TITLE = 'administrator-confirmed-kv';
const targets = [{"hostname":"site-uploader.chilu.dev","service":"site-uploader"},{"hostname":"site-uploader-content.chilu.dev","service":"site-uploader-content"}];
const primary = targets[0];
const defaults = {
  DESTINATION_ACCOUNT_ID: ACCOUNT,
  DESTINATION_STORAGE_ID: STORAGE,
  VERIFIED_ACCOUNT_ID: ACCOUNT,
  RELEASE_OPERATION: 'preflight',
  VERIFIED_STORAGE_ID: STORAGE,
  VERIFIED_STORAGE_NAME: TITLE,
  VERIFIED_ADMIN_WORKER_ID: 'NEW',
  VERIFIED_CONTENT_WORKER_ID: 'NEW',
  CLOUDFLARE_API_TOKEN: 'mock-token',
};
const zone = { id: ZONE, name: 'chilu.dev', status: 'active', account: { id: ACCOUNT } };
const domainFor = (target = primary) => ({
  id: (target === primary ? '4' : '8').repeat(32), hostname: target.hostname, service: target.service,
  zone_id: ZONE, environment: 'production', enabled: true, previews_enabled: false,
});


const WORKER_ID = '6'.repeat(32);
const OTHER_ZONE = '7'.repeat(32);
const pinKey = target => target === primary ? 'VERIFIED_ADMIN_WORKER_ID' : 'VERIFIED_CONTENT_WORKER_ID';
const refFor = domain => ({ id: domain.id, hostname: domain.hostname, zone_id: domain.zone_id, zone_name: 'chilu.dev' });
const workerFor = (target = primary, refs = []) => ({
  id: (target === primary ? '6' : '9').repeat(32), name: target.service,
  subdomain: { enabled: false, previews_enabled: false },
  references: { domains: refs.map(refFor), dispatch_namespace_outbounds: [], durable_objects: [], queues: [], workers: [] },
});
const kvBinding = "SITES";
const settingsFor = target => ({ bindings: [{name: kvBinding, type: 'kv_namespace', namespace_id: STORAGE}, {name: 'MODE', type: 'plain_text', text: target === primary ? 'admin' : 'content'}] });
const existing = (target = primary, domain) => {
  const worker = workerFor(target, domain ? [domain] : []);
  return {
    env: { [pinKey(target)]: worker.id, VERIFIED_ZONE_IDS: ZONE },
    workers: [worker],
    domains: domain ? { [target.hostname]: [domain] } : {},
    aliases: domain ? { [target.service]: [domain] } : {},
  };
};
const pageInfo = result => ({page:1, per_page:100, count:result.length, total_count:result.length, total_pages:result.length ? 1 : 0});

function setup({ env = {}, zones = [zone], accountZones = [zone], workers = [], workerSettings = {}, kv = { id: STORAGE, title: TITLE }, domains = {}, aliases = {}, dns = {}, routes = [], otherRoutes = {}, wildcard = [], responseOverrides = {} } = {}) {
  const calls = [];
  const writes = [];
  const fetch = async (url, init) => {
    assert.equal(init.headers.Authorization, 'Bearer mock-token');
    assert.equal(init.redirect, 'error');
    assert.ok(!init.method || init.method === 'GET', 'preflight must only perform reads');
    const u = new URL(url);
    calls.push(u.pathname + u.search);
    let key, result;
    if (u.pathname === '/client/v4/zones') {
      assert.equal(u.searchParams.get('account.id'), ACCOUNT);
      assert.equal(u.searchParams.get('page'), '1');
      assert.equal(u.searchParams.get('per_page'), '50');
      if (u.searchParams.get('name') === 'chilu.dev') { key = 'zones'; result = zones; }
      else {
        assert.equal(u.searchParams.has('name'), false);
        assert.equal(u.searchParams.get('page'), '1');
        assert.equal(u.searchParams.get('per_page'), '50');
        key = 'account-zones'; result = accountZones;
      }
    } else if (u.pathname === '/client/v4/accounts/' + ACCOUNT + '/workers/workers') {
      assert.equal(u.searchParams.get('page'), '1');
      assert.equal(u.searchParams.get('per_page'), '100');
      key = 'workers'; result = workers;
    } else if (u.pathname.startsWith('/client/v4/accounts/' + ACCOUNT + '/workers/scripts/') && u.pathname.endsWith('/settings')) {
      const service = decodeURIComponent(u.pathname.split('/').at(-2));
      const target = targets.find(t => t.service === service);
      assert.ok(target, 'settings read targets only');
      key = 'settings:' + service; result = workerSettings[service] ?? settingsFor(target);
    } else if (u.pathname === '/client/v4/accounts/' + ACCOUNT + '/storage/kv/namespaces/' + STORAGE) {
      key = 'kv'; result = kv;
    } else if (u.pathname === '/client/v4/accounts/' + ACCOUNT + '/workers/domains') {
      if (u.searchParams.has('hostname')) {
        const hostname = u.searchParams.get('hostname');
        assert.ok(targets.some(target => target.hostname === hostname));
        key = 'domain:' + hostname; result = domains[hostname] ?? [];
      } else {
        const service = u.searchParams.get('service');
        assert.ok(targets.some(target => target.service === service));
        key = 'aliases:' + service; result = aliases[service] ?? [];
      }
    } else if (u.pathname.startsWith('/client/v4/zones/') && u.pathname.endsWith('/workers/routes')) {
      const zoneId = u.pathname.split('/')[4];
      if (zoneId === ZONE) { key = 'routes'; result = routes; }
      else { assert.ok(accountZones.some(z => z.id === zoneId)); key = 'routes:' + zoneId; result = otherRoutes[zoneId] ?? []; }
    } else if (u.pathname === '/client/v4/zones/' + ZONE + '/dns_records') {
      const hostname = u.searchParams.get('name.exact');
      if (hostname === '*.chilu.dev') { key = 'wildcard'; result = wildcard; }
      else { assert.ok(targets.some(target => target.hostname === hostname)); key = 'dns:' + hostname; result = dns[hostname] ?? []; }
    } else {
      assert.fail('Unexpected Cloudflare request: ' + url);
    }
    const override = responseOverrides[key] ?? {};
    return { ok: override.ok ?? true, status: override.status ?? 200,
      json: async () => ({ success: true, errors: [], result, ...(['workers','account-zones','zones','wildcard'].includes(key) || ['domain:', 'aliases:', 'dns:'].some(p => key.startsWith(p)) ? { result_info: pageInfo(result) } : {}), ...override.data }) };
  };
  const run = () => preflight({ env: { ...defaults, ...env } }, fetch,
    (path, contents) => writes.push({ path, contents }));
  return { run, calls, writes };
}
async function rejects(options, expected) {
  const { run, writes } = setup(options);
  await assert.rejects(run, expected);
  assert.equal(writes.length, 0, 'failed preflight must not generate a deployment config');
}

test('valid pinned KV, unique active zone and free hostnames pass', async () => {
  const { run, calls, writes } = setup();
  await run();
  assert.equal(calls.length, 4 + 4 * targets.length);
  assert.equal(writes.length, 0);
});

test('unknown operation or mismatched independently verified account blocks before API calls', async () => {
  for (const env of [{ VERIFIED_ACCOUNT_ID: '5'.repeat(32) }, { RELEASE_OPERATION: 'unknown' }]) {
    const { run, calls } = setup({ env });
    await assert.rejects(run, /Unknown release operation|independently verified repository account ID/);
    assert.deepEqual(calls, []);
  }
});
test('wildcard DNS or potentially intercepting Worker route blocks', async () => {
  await rejects({ wildcard: [{name: '*.chilu.dev', type: 'CNAME', content: 'other'}] }, /Wildcard DNS/);
  for (const pattern of [primary.hostname + '/*', '*.chilu.dev/*', 'https://*chilu.dev/*']) {
    await rejects({ routes: [{ pattern, script: 'unrelated' }] }, /Existing Worker route may intercept/);
  }
  await rejects({ responseOverrides: { routes: { ok: false, status: 403, data: { success: false } } } }, /HTTP 403/);
});
test('missing independently verified KV ID or title blocks before API calls', async () => {
  for (const env of [{ VERIFIED_STORAGE_ID: '' }, { VERIFIED_STORAGE_NAME: '' }]) {
    const { run, calls, writes } = setup({ env });
    await assert.rejects(run, /Missing or mismatched verified/);
    assert.deepEqual(calls, []);
    assert.deepEqual(writes, []);
  }
});
test('unrelated but well-formed KV ID is rejected even before metadata lookup', () =>
  rejects({ env: { DESTINATION_STORAGE_ID: '5'.repeat(32) } }, /Missing or mismatched verified/));
test('different KV title or response ID does not pass', async () => {
  await rejects({ kv: { id: STORAGE, title: 'different-app' } }, /KV ID\/title mismatch/);
  await rejects({ kv: { id: '5'.repeat(32), title: TITLE } }, /KV ID\/title mismatch/);
});
test('legacy and zero identifiers are rejected', async () => {
  for (const id of ['29a193cb46bc44eead50f0719cb29d3f', '0'.repeat(32)]) {
    await rejects({ env: { DESTINATION_STORAGE_ID: id, VERIFIED_STORAGE_ID: id } }, /not the legacy KV/);
  }
  for (const id of ['e8e79c1a939bb7254e5f5f210626ddef', '0'.repeat(32)]) {
    await rejects({ env: { DESTINATION_ACCOUNT_ID: id } }, /not the legacy account/);
  }
});
test('unknown or inactive ownership is rejected', async () => {
  for (const zones of [[], [zone, zone], [{ ...zone, account: { id: '6'.repeat(32) } }], [{ ...zone, status: 'pending' }], [{ ...zone, id: '' }]]) {
    await rejects({ zones }, /uniquely identified active/);
  }
});
test('missing Custom Domain/DNS/KV access fails closed', async () => {
  for (const key of ['kv', 'domain:' + primary.hostname, 'aliases:' + primary.service, 'dns:' + primary.hostname]) {
    await rejects({ responseOverrides: { [key]: { ok: false, status: 403, data: { success: false } } } }, /HTTP 403/);
  }
});
test('partial, malformed, or cursor-paginated list fails closed', async () => {
  const key = 'domain:' + primary.hostname;
  await rejects({ responseOverrides: { [key]: { data: { result: null } } } }, /Invalid Cloudflare list response/);
  for (const result_info of [{ total_pages: 2 }, { cursor: 'more' }, { count: 1 }]) {
    await rejects({ responseOverrides: { [key]: { data: { result_info } } } }, /Incomplete or ambiguous Cloudflare list/);
  }
});
test('an exactly matched already-bound production domain may be redeployed', async () => {
  const domain = domainFor();
  await setup(existing(primary, domain)).run();
  await setup({ ...existing(primary, domain),
    dns: { [primary.hostname]: [{ name: primary.hostname, type: 'Worker', content: primary.service, proxied: true }] } }).run();
});
test('disabled, non-production, different-zone or foreign-worker Custom Domain blocks', async () => {
  for (const changed of [{ enabled: false }, { environment: 'staging' }, { zone_id: '5'.repeat(32) }, { service: 'unrelated-worker' }]) {
    await rejects({ domains: { [primary.hostname]: [{ ...domainFor(), ...changed }] } }, /Custom Domain conflicts/);
  }
  await rejects({ domains: { [primary.hostname]: [domainFor(), domainFor()] } }, /Custom Domain conflicts/);
});
test('additional Worker aliases or inconsistent domain inventory block', async () => {
  const domain = domainFor();
  await rejects({ domains: { [primary.hostname]: [domain] }, aliases: { [primary.service]: [] } }, /another alias/);
  await rejects({ domains: { [primary.hostname]: [domain] },
    aliases: { [primary.service]: [domain, { ...domain, hostname: 'other.chilu.dev' }] } }, /another alias/);
});
test('existing DNS CNAME, A, AAAA or unfamiliar records block with or without custom domain', async () => {
  for (const type of ['CNAME', 'A', 'AAAA', 'TXT', 'Worker']) {
    const dns = { [primary.hostname]: [{ name: primary.hostname, type, content: 'unrelated', proxied: true }] };
    await rejects({ dns }, /Existing DNS record conflicts/);
    await rejects({ ...existing(primary, domainFor()), dns }, /Existing DNS record conflicts/);
  }
});
test('either uploader hostname can block both deployments', async () => {
  const second = targets[1];
  await rejects({ dns: { [second.hostname]: [{ name: second.hostname, type: 'CNAME', content: 'unrelated' }] } }, /site-uploader-content\.chilu\.dev/);
  await rejects({ domains: { [second.hostname]: [{ ...domainFor(second), service: 'unrelated' }] } }, /site-uploader-content\.chilu\.dev/);
});

test('Worker absence must be proven in a complete unique inventory, including error responses', async () => {
  for (const result_info of [null, {}, {page:2,per_page:100,count:0,total_count:0,total_pages:1}, {page:1,per_page:100,count:0,total_count:1,total_pages:1}, {page:1,per_page:100,count:0,total_count:0,total_pages:2}, {page:1,per_page:100,count:0,total_count:0,total_pages:0,cursor:'more'}]) {
    await rejects({responseOverrides:{workers:{data:{result_info}}}}, /Incomplete or ambiguous Cloudflare list/);
  }
  await rejects({responseOverrides:{workers:{ok:false,status:403,data:{success:false}}}}, /HTTP 403/);
  for (const workers of [[{id:'x',name:'unrelated'}], [{id:WORKER_ID,name:'a'},{id:WORKER_ID,name:'b'}], [{id:WORKER_ID,name:'a'},{id:'9'.repeat(32),name:'A'}]]) {
    await rejects({workers}, /Malformed or duplicate Worker inventory/);
  }
});
test('every NEW or immutable Worker pin must be explicitly and independently supplied', async () => {
  for (const pin of [undefined, '', 'site-uploader', '0'.repeat(32)]) await rejects({env:{[pinKey(primary)]:pin}}, /independently verified Worker pin/);
  await rejects({workers:[workerFor()]}, /already exists for NEW pin/);
  await rejects({env:{[pinKey(primary)]:WORKER_ID},workers:[]}, /immutable ID mismatch/);
  await rejects({env:{[pinKey(primary)]:'5'.repeat(32)},workers:[workerFor()]}, /immutable ID mismatch/);
  await rejects({env:{[pinKey(primary)]:WORKER_ID},workers:[{...workerFor(),name:primary.service.toUpperCase()}]}, /immutable ID mismatch/);
  await setup(existing()).run();
});
test('existing worker enabled/unknown workers.dev and preview states must never be disabled automatically', async () => {
  for (const subdomain of [undefined,{}, {enabled:true,previews_enabled:false},{enabled:false,previews_enabled:true},{enabled:false}]) {
    await rejects({...existing(),workers:[{...workerFor(),subdomain}]}, /Existing workers.dev\/preview/);
  }
  const domain={...domainFor(),previews_enabled:true};
  await rejects(existing(primary,domain), /Custom Domain conflicts/);
});
test('Worker binding and dependency metadata must preserve the correct shared KV', async () => {
  for (const bindings of [undefined, [], [{name:kvBinding,type:'kv_namespace',namespace_id:'5'.repeat(32)}], [{name:kvBinding,type:'secret_text'}]]) {
    await rejects({...existing(),workerSettings:{[primary.service]:{bindings}}},
      /Unknown existing Worker bindings|KV binding does not match/);
  }
  await rejects({...existing(),workerSettings:{[primary.service]:{bindings:[...settingsFor(primary).bindings,{name:'OTHER',type:'r2_bucket'}]}}}, /Unexpected existing Worker binding/);
  await rejects({...existing(),workerSettings:{[primary.service]:{bindings:[...settingsFor(primary).bindings,{name:kvBinding,type:'kv_namespace',namespace_id:STORAGE}]}}}, /Unknown existing Worker bindings/);
  await rejects({...existing(),responseOverrides:{['settings:'+primary.service]:{ok:false,status:403,data:{success:false}}}}, /HTTP 403/);
  const worker=workerFor();
  await rejects({...existing(),workers:[{...worker,references:undefined}]}, /routing\/dependencies are unknown/);
  await rejects({...existing(),workers:[{...worker,references:{...worker.references,queues:[{queue_id:'q'}]}}]}, /routing\/dependencies are unknown/);
});
test('an extra or unverified custom domain in Worker metadata cannot disappear', async () => {
  const domain=domainFor();
  await rejects({...existing(primary,domain),workers:[workerFor(primary,[])]}, /references contain an additional alias/);
  await rejects({...existing(primary,domain),workers:[workerFor(primary,[domain,{...domain,hostname:'other.example.net',zone_id:OTHER_ZONE,id:'7'.repeat(32)}])]}, /references contain an additional alias/);
  await rejects({domains:{[primary.hostname]:[domain]}, aliases:{[primary.service]:[domain]}}, /no independently verified Worker ID/);
});
test('normal routes for intended Worker, even alternate hostnames, must block both new and existing plans', async () => {
  for (const pattern of [primary.hostname+'/*', 'legacy-alias.chilu.dev/*', 'https://*.chilu.dev/path*']) {
    await rejects({routes:[{pattern,script:primary.service}]}, /Existing normal Worker route uses target service/);
    await rejects({...existing(),routes:[{pattern,script:primary.service}]}, /Existing normal Worker route uses target service/);
  }
  await rejects({routes:[{pattern:primary.hostname+'/*',script:null}]}, /Existing Worker route may intercept/);
  await setup({routes:[{pattern:'other.chilu.dev/*',script:'unrelated'}]}).run();
});
test('existing Worker requires all independently verified account zones and must preserve routes on other zones', async () => {
  const ex=existing();
  const other={id:OTHER_ZONE,name:'example.net',status:'active',account:{id:ACCOUNT}};
  for (const p of ['',OTHER_ZONE,ZONE+','+ZONE]) await rejects({...ex,env:{...ex.env,VERIFIED_ZONE_IDS:p}}, /independently verified full account zone IDs/);
  await rejects({...ex,env:{...ex.env,VERIFIED_ZONE_IDS:ZONE+','+OTHER_ZONE}}, /zone inventory differs/);
  await rejects({...ex,accountZones:[zone,other]}, /zone inventory differs/);
  await rejects({...ex,accountZones:[zone,{...other,account:{id:'9'.repeat(32)}}],env:{...ex.env,VERIFIED_ZONE_IDS:ZONE+','+OTHER_ZONE}}, /zone inventory differs/);
  const all={...ex,accountZones:[zone,other],env:{...ex.env,VERIFIED_ZONE_IDS:ZONE+','+OTHER_ZONE}};
  await rejects({...all,otherRoutes:{[OTHER_ZONE]:[{pattern:'legacy.example.net/*',script:primary.service}]}}, /Existing normal Worker route uses target service/);
  await rejects({...all,responseOverrides:{['routes:'+OTHER_ZONE]:{ok:false,status:403,data:{success:false}}}}, /HTTP 403/);
  await rejects({...all,responseOverrides:{'account-zones':{data:{result_info:null}}}}, /Incomplete or ambiguous Cloudflare list/);
  await setup(all).run();
});

test('each uploader Worker gets an independent pin and second publish rechecks only the administrative target', async () => {
  const secondary=targets[1];
  await rejects({workers:[workerFor(secondary)]}, /already exists for NEW pin/);
  await rejects({env:{[pinKey(primary)]:WORKER_ID,[pinKey(secondary)]:WORKER_ID}}, /independently verified Worker pin/);
  await rejects({...existing(secondary),workers:[{...workerFor(secondary),subdomain:{enabled:false,previews_enabled:true}}]}, /Existing workers.dev\/preview/);
  const content=workerFor(secondary);
  const {run}=setup({env:{PREFLIGHT_SERVICE:primary.service},workers:[content]});
  await run(); // already-created content Worker does not bypass the admin NEW check.
  await rejects({env:{PREFLIGHT_SERVICE:primary.service},workers:[content,workerFor()]}, /already exists for NEW pin/);
  await rejects({env:{PREFLIGHT_SERVICE:'unrelated'}}, /Unknown internal preflight target/);
  const contentState={...existing(secondary),workerSettings:{[secondary.service]:{bindings:[{name:kvBinding,type:'kv_namespace',namespace_id:STORAGE},{name:'MODE',type:'plain_text',text:'admin'}]}}};
  await rejects(contentState,/Unexpected existing Worker binding/);
});


test('every paginated endpoint requires complete typed metadata; malformed envelopes fail closed', async () => {
  const keys=['zones','workers','domain:'+primary.hostname,'aliases:'+primary.service,'dns:'+primary.hostname,'wildcard'];
  for (const key of keys) {
    const n=key === 'zones' ? 1 : 0;
    const info={page:1,per_page:100,count:n,total_count:n,total_pages:n ? 1 : 0};
    for (const result_info of [undefined,null,{},[], {...info,total_count: Math.max(0,n-1),count:n+1}, {...info,total_count:n+1}, {...info,per_page:'100'}, {...info,total_pages:2}, {...info,cursor:0}, {...info,page:'1'}, {...info,total_count:-1}]) {
      await rejects({responseOverrides:{[key]:{data:{result_info}}}}, /Incomplete or ambiguous Cloudflare list/);
    }
    for (const data of [{errors:undefined},{errors:null},{errors:{}},{errors:[{}]},{success:'true'}]) {
      await rejects({responseOverrides:{[key]:{data}}}, /Cloudflare preflight failed/);
    }
  }
  // An unpaginated routes response may omit metadata; if present it must agree.
  await setup().run();
  await rejects({responseOverrides:{routes:{data:{result_info:{page:1,count:0,total_count:1,per_page:100,total_pages:1}}}}}, /Incomplete or ambiguous Cloudflare list/);
  await rejects({responseOverrides:{routes:{data:{errors:'[]'}}}}, /Cloudflare preflight failed/);
  await rejects({responseOverrides:{workers:{ok:1}}}, /Cloudflare preflight failed/);
});

test('the same pinned preflight runs before dry-run and again before the real deployment', () => {
  const calls = [...workflow.matchAll(/node "\$RUNNER_TEMP\/chilu-deploy-preflight\.mjs"/g)].map(m => m.index);
  const dryRun = workflow.indexOf('--dry-run');
  const deploy = workflow.indexOf('--keep-vars');
  assert.equal(calls.length, 3);
  assert.ok(calls[0] < dryRun && dryRun < calls[1] && calls[1] < deploy);
  assert.ok(calls[2] > deploy && calls[2] < workflow.indexOf('--keep-vars', deploy + 1));
  assert.match(workflow, /PREFLIGHT_SERVICE=site-uploader node/);
  const contentSmoke = workflow.indexOf('node scripts/chilu-release-smoke.mjs content');
  assert.ok(deploy < contentSmoke && contentSmoke < calls[2], 'the live content endpoint must pass before admin publication');
  assert.equal((workflow.match(/vars\.CHILU_VERIFIED_STORAGE_ID/g) ?? []).length, 2);
  assert.equal((workflow.match(/vars\.CHILU_VERIFIED_STORAGE_NAME/g) ?? []).length, 2);
  assert.equal((workflow.match(/vars\.CHILU_VERIFIED_ACCOUNT_ID/g) ?? []).length, 2);
  assert.match(workflow, /default: preflight/);
  assert.equal((workflow.match(/if: inputs\.operation == 'publish'/g) ?? []).length, 2);
  assert.doesNotMatch(workflow, /continue-on-error: true/);
});


test('accept only the observed success envelopes on Worker inventories', async () => {
  const inventory=Array.from({length:14},(_,i)=>({id:(i+1).toString(16).padStart(32,'0'),name:'unrelated-'+i}));
  const compact=(n,per)=>({page:1,per_page:per,count:n,total_count:n});
  const raw=(n,per)=>({errors:null,messages:null,result_info:compact(n,per)});
  const dom='domain:'+primary.hostname, alias='aliases:'+primary.service;
  await setup({workers:inventory,responseOverrides:{workers:{data:raw(14,100)},[dom]:{data:raw(0,0)},[alias]:{data:raw(0,0)}}}).run();
  for(const [key,n,per] of [['workers',14,100],[dom,0,0],[alias,0,0]]) {
    const fresh=x=>({workers:inventory,responseOverrides:{[key]:{data:{...raw(n,per),...x}}}});
    for(const wrong of [{errors:undefined},{errors:[{code:10000}]},{errors:{}},{success:false},{messages:[{code:123}]}])
      await rejects(fresh(wrong),/preflight failed/);
    for(const patch of [{page:2},{count:n+1},{total_count:n+1},{total_pages:3},{per_page:-1},{per_page:'100'},{cursor:'more'},{next_cursor:'more'},{cursors:{after:'more'}},{unexpected_paging:1}])
      await rejects(fresh({result_info:{...compact(n,per),...patch}}),/Incomplete or ambiguous/);
    await rejects(fresh({result_info:undefined}),/Incomplete or ambiguous/);
  }
  for(const key of ['kv','zones','routes','dns:'+primary.hostname,'wildcard']) {
    await rejects({responseOverrides:{[key]:{data:{errors:null,messages:null}}}},/preflight failed/);
  }
  await rejects({responseOverrides:{workers:{data:raw(0,0)}}},/Incomplete or ambiguous/);
  await rejects({responseOverrides:{zones:{data:{result_info:compact(1,50)}}}},/Incomplete or ambiguous/);
});


test('null-only pagination variations never loosen a conventional success envelope', async () => {
  const key = 'domain:'+primary.hostname;
  const compact = { page:1, per_page:100, count:0, total_count:0 };
  const empty = { ...compact, per_page:0, total_pages:0 };
  for(const errors of [[],null]) for(const messages of [[],undefined]) {
    await rejects({responseOverrides:{[key]:{data:{errors,messages,result_info:compact}}}},/preflight failed|Incomplete or ambiguous/);
    await rejects({responseOverrides:{[key]:{data:{errors,messages,result_info:empty}}}},/preflight failed|Incomplete or ambiguous/);
  }
  for(const info of [compact,empty]) await rejects({responseOverrides:{[key]:{data:{errors:[],messages:null,result_info:info}}}},/Incomplete or ambiguous/);
});
