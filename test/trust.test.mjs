import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trustCheck, HEADER_MARK } from '../lib/trust.js';

const req = (headers) => ({ headers });
const origin = 'http://127.0.0.1:4495';

test('缺自定义头一律拒', () => {
  assert.equal(trustCheck(req({}), origin).ok, false);
  assert.equal(trustCheck(req({}), origin).reason, 'missing-mark');
});

test('cross-site 直接拒', () => {
  const r = trustCheck(req({ [HEADER_MARK]: '1', 'sec-fetch-site': 'cross-site' }), origin);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'site:cross-site');
});

test('桌面壳页面不带 Origin 也放行', () => {
  assert.equal(trustCheck(req({ [HEADER_MARK]: '1' }), origin).ok, true);
  assert.equal(trustCheck(req({ [HEADER_MARK]: '1', 'sec-fetch-site': 'same-origin' }), origin).ok, true);
});

test('dsh-app 协议 Origin 放行', () => {
  assert.equal(trustCheck(req({ [HEADER_MARK]: '1', origin: 'dsh-app://app' }), origin).ok, true);
});

test('同源放行，回环互换也算同源', () => {
  assert.equal(trustCheck(req({ [HEADER_MARK]: '1', origin }), origin).ok, true);
  assert.equal(trustCheck(req({ [HEADER_MARK]: '1', origin: 'http://localhost:4495' }), 'http://127.0.0.1:4495').ok, true);
});

test('端口不同、协议不同、外部主机都拒', () => {
  assert.equal(trustCheck(req({ [HEADER_MARK]: '1', origin: 'http://127.0.0.1:4496' }), origin).reason, 'port-mismatch');
  assert.equal(trustCheck(req({ [HEADER_MARK]: '1', origin: 'https://127.0.0.1:4495' }), origin).reason, 'proto-mismatch');
  assert.equal(trustCheck(req({ [HEADER_MARK]: '1', origin: 'http://example.com:4495' }), origin).reason, 'host-mismatch');
});

test('坏 Origin 与服务端 origin 缺失都拒', () => {
  assert.equal(trustCheck(req({ [HEADER_MARK]: '1', origin: 'not a url' }), origin).reason, 'bad-origin');
  assert.equal(trustCheck(req({ [HEADER_MARK]: '1', origin }), '').reason, 'no-server-origin');
});
