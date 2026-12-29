import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { apply, name } from '../index.js';

const MARK = { 'x-dhdm': '1' };

async function boot(opts = {}) {
  const home = await mkdtemp(join(tmpdir(), 'dhdm-home-'));
  await mkdir(join(home, 'cache'), { recursive: true });
  await writeFile(join(home, 'cache', 'x.bin'), Buffer.alloc(64));
  await mkdir(join(home, 'attachments'), { recursive: true });
  process.env.DSH_HOME = home;
  const routes = new Map();
  const ctx = {
    inject(_deps, cb) {
      cb({
        webServer: {
          getOrigin: () => 'http://127.0.0.1:4495',
          register(route) {
            routes.set(route.path, route.handler);
            return () => routes.delete(route.path);
          },
        },
        get: (key) => (key === 'connection' ? opts.connection : undefined),
        effect: (fn) => fn(),
      });
    },
  };
  ctx.get = (key) => (key === 'connection' ? opts.connection : undefined);
  apply(ctx);
  return { home, routes };
}

async function call(routes, path, { method = 'GET', headers = MARK, body } = {}) {
  const handler = routes.get(path);
  assert.ok(handler, 'missing route ' + path);
  const req = {
    method,
    headers,
    on(event, cb) {
      if (event === 'end') {
        if (body !== undefined) this._data = JSON.stringify(body);
        cb();
        return;
      }
      if (event === 'data' && body !== undefined) this._data = JSON.stringify(body);
      if (event === 'error') { /* noop */ }
    },
  };
  // 简化：直接把 body 注入 chunks 收集逻辑
  const reqShim = {
    method,
    headers,
    on(event, cb) {
      if (event === 'data' && body !== undefined) cb(Buffer.from(JSON.stringify(body)));
      if (event === 'end') cb();
    },
    destroy() {},
  };
  let statusCode = 0;
  let payload = '';
  const res = {
    setHeader() {},
    end(text) { payload += text || ''; },
    set statusCode(v) { statusCode = v; },
    get statusCode() { return statusCode; },
  };
  await handler(reqShim, res);
  return { status: statusCode, data: JSON.parse(payload || '{}') };
}

test('包名固定', () => {
  assert.equal(name, 'dsh-dhdm');
});

test('缺自定义头 → 403', async () => {
  const { routes } = await boot();
  const res = await call(routes, '/dhdm/status', { headers: {} });
  assert.equal(res.status, 403);
});

test('宿主准入拒绝 → 该状态码，且不吃自有头闸的判决', async () => {
  const seen = [];
  const { routes } = await boot({
    connection: { requestRejection: (req) => { seen.push(req.headers['x-dhdm']); return 401; } },
  });
  const res = await call(routes, '/dhdm/status', { headers: {} });
  assert.equal(res.status, 401);
  assert.equal(res.data.reason, 'connection');
  assert.deepEqual(seen, [undefined], '拒绝要先于自有闸，请求应被交给 connection');
});

test('宿主准入放行后仍要过自有头闸', async () => {
  const { routes } = await boot({ connection: { requestRejection: () => undefined } });
  const denied = await call(routes, '/dhdm/status', { headers: {} });
  assert.equal(denied.status, 403);
  assert.equal(denied.data.reason, 'missing-mark');
  const ok = await call(routes, '/dhdm/status');
  assert.equal(ok.status, 200);
});

test('0.4 connection.admit 拒绝 → 该状态码，先于自有头闸', async () => {
  const seen = [];
  const { routes } = await boot({
    connection: { admit: (req) => { seen.push(req.headers['x-dhdm']); return { rejection: 403 }; } },
  });
  const res = await call(routes, '/dhdm/status', { headers: {} });
  assert.equal(res.status, 403);
  assert.equal(res.data.reason, 'connection');
  assert.deepEqual(seen, [undefined], '拒绝要先于自有闸，请求应被交给 connection.admit');
});

test('0.4 connection.admit 给出 peer → 放行并继续过自有头闸', async () => {
  const { routes } = await boot({ connection: { admit: () => ({ peer: { principal: { kind: 'owner' } } }) } });
  const denied = await call(routes, '/dhdm/status', { headers: {} });
  assert.equal(denied.status, 403);
  assert.equal(denied.data.reason, 'missing-mark');
  const ok = await call(routes, '/dhdm/status');
  assert.equal(ok.status, 200);
});

test('0.4 connection.admit 抛错按放行处理', async () => {
  const { routes } = await boot({ connection: { admit: () => { throw new Error('boom'); } } });
  const res = await call(routes, '/dhdm/status');
  assert.equal(res.status, 200);
});

test('connection 抛错按放行处理，不回退成 500', async () => {
  const { routes } = await boot({ connection: { requestRejection: () => { throw new Error('boom'); } } });
  const res = await call(routes, '/dhdm/status');
  assert.equal(res.status, 200);
});

test('status 返回版本闸与状态目录，不含凭据', async () => {
  process.env.DSH_VERSION = '0.3.0-rc.4';
  const { routes } = await boot();
  const res = await call(routes, '/dhdm/status');
  assert.equal(res.status, 200);
  assert.equal(res.data.ok, true);
  assert.equal(res.data.dhdm.versionGate.ok, true);
  assert.equal(res.data.dhdm.versionGate.minimum, '0.3.0-rc.4');
  assert.ok(res.data.dhdm.stateDir.endsWith('dhdm'));
});

test('版本太低时 versionGate.ok 为 false 但不拦加载', async () => {
  process.env.DSH_VERSION = '0.2.1-rc.5';
  const { routes } = await boot();
  const res = await call(routes, '/dhdm/status');
  assert.equal(res.status, 200);
  assert.equal(res.data.dhdm.versionGate.ok, false);
});

test('sizes 三项分列，sessions 不可清理', async () => {
  delete process.env.DSH_VERSION;
  const { home, routes } = await boot();
  const res = await call(routes, '/dhdm/sizes');
  assert.equal(res.status, 200);
  const keys = res.data.items.map((item) => item.key);
  assert.deepEqual(keys, ['cache', 'attachments', 'sessions']);
  const cache = res.data.items.find((item) => item.key === 'cache');
  assert.equal(cache.bytes, 64);
  assert.equal(cache.cleanable, true);
  assert.equal(res.data.items.find((item) => item.key === 'sessions').cleanable, false);
  assert.ok(cache.path.startsWith(home));
});

test('clean 预览只列勾选且可清理的项', async () => {
  const { routes } = await boot();
  const res = await call(routes, '/dhdm/clean', { method: 'POST', body: { items: ['cache', 'sessions'], dryRun: true } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.plan.delete.map((item) => item.key), ['cache']);
  assert.equal(res.data.plan.bytes, 64);
});

test('clean 没选可清理项 → 400', async () => {
  const { routes } = await boot();
  const res = await call(routes, '/dhdm/clean', { method: 'POST', body: { items: ['sessions'] } });
  assert.equal(res.status, 400);
});

test('abort 会把上次报告写成 aborted', async () => {
  const { routes } = await boot();
  const res = await call(routes, '/dhdm/abort', { method: 'POST' });
  assert.equal(res.status, 200);
  const logs = await call(routes, '/dhdm/logs');
  assert.equal(logs.data.last.state, 'aborted');
});

test('方法不对 → 405', async () => {
  const { routes } = await boot();
  const res = await call(routes, '/dhdm/status', { method: 'POST' });
  assert.equal(res.status, 405);
});
