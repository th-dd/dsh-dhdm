import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { measureDir, formatBytes } from '../lib/measure.js';

test('统计文件数、字节与最后修改时间', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dhdm-'));
  try {
    await writeFile(join(root, 'a.txt'), 'hello', 'utf8');
    await mkdir(join(root, 'sub'));
    await writeFile(join(root, 'sub', 'b.txt'), 'world!!', 'utf8');
    const result = await measureDir(root);
    assert.equal(result.exists, true);
    assert.equal(result.files, 2);
    assert.equal(result.bytes, 12);
    assert.ok(result.mtimeMs > 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('不存在的目录返回 exists=false 而不是抛错', async () => {
  const result = await measureDir(join(tmpdir(), 'dhdm-nope-' + Date.now()));
  assert.equal(result.exists, false);
  assert.equal(result.bytes, 0);
});

test('条目上限会截断', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dhdm-'));
  try {
    for (let i = 0; i < 12; i += 1) await writeFile(join(root, i + '.txt'), 'x', 'utf8');
    const result = await measureDir(root, { maxEntries: 5 });
    assert.equal(result.truncated, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('体积格式化', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(2048), '2.00 KB');
  assert.ok(formatBytes(5 * 1024 * 1024).endsWith('MB'));
});
