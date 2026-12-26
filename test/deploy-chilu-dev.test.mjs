import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const workflow = readFileSync(new URL('../.github/workflows/deploy-chilu-dev.yml', import.meta.url), 'utf8');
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
  CLOUDFLARE_API_TOKEN: 'mock-token',
};
const zone = { id: ZONE, name: 'chilu.dev', status: 'active', account: { id: ACCOUNT } };
const domainFor = (target = primary) => ({
  id: '4'.repeat(32), hostname: target.hostname, service: target.service,
  zone_id: ZONE, environment: 'production', enabled: true,
});

function setup({ env = {}, zones = [zone], kv = { id: STORAGE, title: TITLE }, domains = {}, aliases = {}, dns = {}, routes = [], wildcard = [], responseOverrides = {} } = {}) {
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
      assert.equal(u.searchParams.get('name'), 'chilu.dev');
      assert.equal(u.searchParams.get('account.id'), ACCOUNT);
      key = 'zones'; result = zones;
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
    } else if (u.pathname === '/client/v4/zones/' + ZONE + '/workers/routes') {
      key = 'routes'; result = routes;
    } else if (u.pathname === '/client/v4/zones/' + ZONE + '/dns_records') {
      const hostname = u.searchParams.get('name.exact');
      if (hostname === '*.chilu.dev') { key = 'wildcard'; result = wildcard; }
      else { assert.ok(targets.some(target => target.hostname === hostname)); key = 'dns:' + hostname; result = dns[hostname] ?? []; }
    } else {
      assert.fail('Unexpected Cloudflare request: ' + url);
    }
    const override = responseOverrides[key] ?? {};
    return { ok: override.ok ?? true, status: override.status ?? 200,
      json: async () => ({ success: true, result, ...override.data }) };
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
  assert.equal(calls.length, 2 + 5 * targets.length);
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
    await rejects({ responseOverrides: { [key]: { data: { result_info } } } }, /Incomplete Cloudflare list/);
  }
});
test('an exactly matched already-bound production domain may be redeployed', async () => {
  const domain = domainFor();
  await setup({ domains: { [primary.hostname]: [domain] }, aliases: { [primary.service]: [domain] } }).run();
  await setup({ domains: { [primary.hostname]: [domain] }, aliases: { [primary.service]: [domain] },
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
    await rejects({ dns, domains: { [primary.hostname]: [domainFor()] }, aliases: { [primary.service]: [domainFor()] } }, /Existing DNS record conflicts/);
  }
});
test('either uploader hostname can block both deployments', async () => {
  const second = targets[1];
  await rejects({ dns: { [second.hostname]: [{ name: second.hostname, type: 'CNAME', content: 'unrelated' }] } }, /site-uploader-content\.chilu\.dev/);
  await rejects({ domains: { [second.hostname]: [{ ...domainFor(second), service: 'unrelated' }] } }, /site-uploader-content\.chilu\.dev/);
});
test('the same pinned preflight runs before dry-run and again before the real deployment', () => {
  const calls = [...workflow.matchAll(/node "\$RUNNER_TEMP\/chilu-deploy-preflight\.mjs"/g)].map(m => m.index);
  const dryRun = workflow.indexOf('--dry-run');
  const deploy = workflow.indexOf('--keep-vars');
  assert.equal(calls.length, 2);
  assert.ok(calls[0] < dryRun && dryRun < calls[1] && calls[1] < deploy);
  assert.equal((workflow.match(/vars\.CHILU_VERIFIED_STORAGE_ID/g) ?? []).length, 2);
  assert.equal((workflow.match(/vars\.CHILU_VERIFIED_STORAGE_NAME/g) ?? []).length, 2);
  assert.equal((workflow.match(/vars\.CHILU_VERIFIED_ACCOUNT_ID/g) ?? []).length, 2);
  assert.match(workflow, /default: preflight/);
  assert.equal((workflow.match(/if: inputs\.operation == 'publish'/g) ?? []).length, 2);
  assert.doesNotMatch(workflow, /continue-on-error: true/);
});
