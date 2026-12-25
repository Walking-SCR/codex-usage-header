import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
const moduleUrl = process.env.QUOTA_MODULE_PATH
  ? pathToFileURL(process.env.QUOTA_MODULE_PATH).href
  : new URL('../src/extended-usage.mjs', import.meta.url).href;
const { GeminiQuotaManager } = await import(moduleUrl);

let mode = 'v8';
let calls = [];
const server = createServer((req, res) => {
  calls.push(req.url);
  req.resume();
  if (mode === 'legacy' && req.url.startsWith('/v8/')) {
    res.writeHead(404).end();
  } else if (mode === 'denied') {
    res.writeHead(401).end();
  } else if (mode === 'upstream404') {
    res.writeHead(200).end(JSON.stringify({ status_code: 404, body: '{}' }));
  } else {
    res.writeHead(200).end(JSON.stringify({ status_code: 200, body: '{"groups":[]}' }));
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
try {
  const manager = new GeminiQuotaManager({ cliProxyUrl: `http://127.0.0.1:${server.address().port}` });
  manager.readManagementKey = () => 'fixture';
  assert.deepEqual(await manager.fetchQuotaViaApiCall('fixture'), { groups: [] });
  assert.deepEqual(calls, ['/v8/management/requests/api-call']);
  mode = 'legacy'; calls = [];
  assert.deepEqual(await manager.fetchQuotaViaApiCall('fixture'), { groups: [] });
  assert.deepEqual(calls, ['/v8/management/requests/api-call', '/v0/management/api-call']);
  for (const failure of ['denied', 'upstream404']) {
    mode = failure; calls = [];
    await assert.rejects(manager.fetchQuotaViaApiCall('fixture'));
    assert.deepEqual(calls, ['/v8/management/requests/api-call']);
  }
} finally {
  await new Promise(resolve => server.close(resolve));
}
console.log('Management API compatibility passed');
