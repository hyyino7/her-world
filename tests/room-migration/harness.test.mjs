import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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

test('身体字段不符合现行读取要求时保留原件并拒绝放行', t => {
  const fixture = files(t);
  for (const invalid of [{ gardenClockEnabled: 'false' }, { offlineBodyWindow: {} }]) {
    const original = JSON.stringify({ ...emptyHomeState(), ...invalid });
    writeFileSync(fixture.homeFile, original);
    assert.throws(() => runRoomMigration(fixture), /迁移未放行/);
    assert.equal(readFileSync(fixture.homeFile, 'utf8'), original);
    assert.equal(existsSync(fixture.completionFile), false);
  }
});

test('身体文件或所属目录是链接时拒绝放行，缺档时不初始化', t => {
  const fixture = files(t);
  const root = dirname(fixture.homeFile);
  const original = readFileSync(fixture.homeFile);
  const linkedDirectory = join(root, 'linked-directory');
  symlinkSync(root, linkedDirectory, 'dir');
  assert.throws(() => runRoomMigration({ ...fixture, homeFile: join(linkedDirectory, 'home.json') }), /迁移未放行/);

  const target = join(root, 'original.json');
  rmSync(fixture.homeFile);
  writeFileSync(target, original);
  for (const link of [symlinkSync, linkSync]) {
    link(target, fixture.homeFile);
    assert.throws(() => runRoomMigration(fixture), /迁移未放行/);
    rmSync(fixture.homeFile);
  }
  assert.throws(() => runRoomMigration(fixture), /迁移未放行/);
  assert.equal(existsSync(fixture.homeFile), false);
  assert.equal(existsSync(fixture.completionFile), false);
  assert.deepEqual(readFileSync(target), original);
});
