import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseVersion, satisfiesAtLeast, asarCandidates } from '../lib/version.js';

test('按号段比较', () => {
  assert.equal(satisfiesAtLeast('0.2.2-rc.5', '0.2.2-rc.5'), true);
  assert.equal(satisfiesAtLeast('0.2.3', '0.2.2-rc.5'), true);
  assert.equal(satisfiesAtLeast('0.2.1', '0.2.2-rc.5'), false);
  assert.equal(satisfiesAtLeast('0.3.0-rc.1', '0.2.2-rc.5'), true);
});

test('预发布号比同号正式版小', () => {
  assert.equal(satisfiesAtLeast('0.2.2-rc.5', '0.2.2'), false);
  assert.equal(satisfiesAtLeast('0.2.2', '0.2.2-rc.5'), true);
  assert.equal(satisfiesAtLeast('0.2.2-rc.4', '0.2.2-rc.5'), false);
  assert.equal(satisfiesAtLeast('0.2.2-rc.10', '0.2.2-rc.5'), true);
});

test('0.3.0-rc.4 起放行', () => {
  assert.equal(satisfiesAtLeast('0.3.0-rc.4', '0.3.0-rc.4'), true);
  assert.equal(satisfiesAtLeast('0.3.0-rc.3', '0.3.0-rc.4'), false);
  assert.equal(satisfiesAtLeast('0.3.0', '0.3.0-rc.4'), true);
  assert.equal(satisfiesAtLeast('0.3.1', '0.3.0-rc.4'), true);
});

test('范围写法会剥掉前缀', () => {
  assert.equal(satisfiesAtLeast('0.2.2-rc.5', '^0.2.2-rc.5'), true);
  assert.equal(satisfiesAtLeast('0.2.2-rc.5', '>=0.2.2-rc.5'), true);
});

test('engines 与 compatibility 都声明显式范围，覆盖 0.3 与 0.4 系列直到 0.5.0 前', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.engines.dsh, '>=0.3.0-rc.4 <0.5.0-0');
  assert.equal(pkg.dsh.compatibility.dsh, '>=0.3.0-rc.4 <0.5.0-0');
});

test('解析不出来返回 null', () => {
  assert.equal(parseVersion('abc'), null);
  assert.equal(satisfiesAtLeast('', '0.2.2'), null);
  assert.equal(satisfiesAtLeast('0.2.2', 'not-a-version'), null);
});

test('asar 候选包含 resources 形式且能剥 MSYS 前缀', () => {
  const candidates = asarCandidates('C:/x/node.exe', ['node', 'D:/a/resources/app.asar/dsh/x.js']);
  assert.ok(candidates.some((item) => item.includes('app.asar')));
  assert.ok(candidates.some((item) => item.includes('resources')));
});
