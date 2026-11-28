import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPwsh, HIDDEN_ARGS } from '../lib/shell.js';

test('识别 pwsh 名称', () => {
  assert.equal(isPwsh('C:\\x\\pwsh.exe'), true);
  assert.equal(isPwsh('pwsh'), true);
  assert.equal(isPwsh('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'), false);
});

test('隐藏参数同时含 Hidden 与 Bypass', () => {
  assert.ok(HIDDEN_ARGS.includes('-WindowStyle'));
  assert.ok(HIDDEN_ARGS.includes('Hidden'));
  assert.ok(HIDDEN_ARGS.includes('Bypass'));
  assert.ok(HIDDEN_ARGS.includes('-NoProfile'));
});
