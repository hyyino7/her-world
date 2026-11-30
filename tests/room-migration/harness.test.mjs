import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { emptyHomeState } from '#feiyu-home';
import { runRoomMigration } from './harness.mjs';

function files(t) {
  const root = mkdtempSync(join(tmpdir(), 'room-migration-harness-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const homeFile = join(root, 'home.json');
  writeFileSync(homeFile, JSON.stringify(emptyHomeState()));
  return { homeFile, completionFile: join(root, 'completion.json') };
}

test('恒等步骤保留身体存档，完成凭证重跑时跳过', t => {
  const fixture = files(t);
  const home = readFileSync(fixture.homeFile);
  assert.deepEqual(runRoomMigration(fixture).applied, ['completion']);
  assert.deepEqual(runRoomMigration(fixture).skipped, ['default-layout', 'body-references', 'plan-references', 'completion']);
  assert.deepEqual(readFileSync(fixture.homeFile), home);
});

test('步骤未写成目标状态时不写完成凭证，也不执行后续步骤', t => {
  const fixture = files(t);
  assert.throws(() => runRoomMigration(fixture, {
    'body-references': { reached: () => false, apply() {} },
    'plan-references': { reached: () => assert.fail('执行了后续步骤') },
  }), /body-references/);
  assert.equal(existsSync(fixture.completionFile), false);
});
