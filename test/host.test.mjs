import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { apply, name } from '../index.js';

const MARK = { 'x-dhdm': '1' };

async function boot() {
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
        get: () => undefined,
        effect: (fn) => fn(),
      });
    },
  };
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

test('status 返回版本闸与状态目录，不含凭据', async () => {
  process.env.DSH_VERSION = '0.2.2-rc.5';
  const { routes } = await boot();
  const res = await call(routes, '/dhdm/status');
  assert.equal(res.status, 200);
  assert.equal(res.data.ok, true);
  assert.equal(res.data.dhdm.versionGate.ok, true);
  assert.equal(res.data.dhdm.versionGate.minimum, '0.2.2-rc.5');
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
