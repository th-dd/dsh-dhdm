import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPlan, isCleanable, MAX_RECYCLE_PATH } from '../lib/plan.js';

const candidates = [
  { key: 'cache', path: 'C:/x/cache', bytes: 1000, files: 3 },
  { key: 'attachments', path: 'C:/x/attachments', bytes: 2000, files: 5 },
  { key: 'sessions', path: 'C:/x/sessions', bytes: 9000, files: 9 },
];

test('只取勾选且可清理的项', () => {
  const plan = buildPlan(candidates, ['cache', 'sessions']);
  assert.deepEqual(plan.delete.map((item) => item.key), ['cache']);
  assert.equal(plan.bytes, 1000);
  assert.equal(plan.files, 3);
});

test('sessions 不可清理', () => {
  assert.equal(isCleanable('sessions'), false);
  assert.equal(isCleanable('cache'), true);
});

test('超长路径降级到 longPath 而不是删除', () => {
  const long = { key: 'attachments', path: 'C:/' + 'a'.repeat(MAX_RECYCLE_PATH), bytes: 5, files: 1 };
  const plan = buildPlan([long], ['attachments']);
  assert.deepEqual(plan.delete, []);
  assert.deepEqual(plan.longPath.map((item) => item.key), ['attachments']);
});

test('候选里没有的 key 进 unknown，重复项只算一次', () => {
  const plan = buildPlan([candidates[0], candidates[0]], ['cache', 'attachments']);
  assert.equal(plan.delete.length, 1);
  assert.deepEqual(plan.unknown, ['attachments']);
});

test('sessions 被勾上也不删、也不报 unknown', () => {
  const plan = buildPlan(candidates, ['sessions']);
  assert.deepEqual(plan.delete, []);
  assert.deepEqual(plan.unknown, []);
});

test('路径为空的项进 unknown', () => {
  const plan = buildPlan([{ key: 'cache', path: '', bytes: 1, files: 1 }], ['cache']);
  assert.deepEqual(plan.delete, []);
  assert.deepEqual(plan.unknown, ['cache']);
});
