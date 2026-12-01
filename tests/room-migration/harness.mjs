import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { durableWrite } from '../../dist/src/world/life/lifeStore.js';
import { CompanionRoom } from '../../dist/src/living/body/room.js';

const order = ['default-layout', 'body-references', 'plan-references'];
const receipt = JSON.stringify({ completed: order }) + '\n';
const identity = { reached: () => true };

// 阶段 0 只验证续做协议。正式步骤各自根据磁盘目标判断是否完成。
export function runRoomMigration({ homeFile, completionFile }, steps = {}) {
  try {
    const directory = dirname(homeFile);
    if (basename(homeFile) !== 'home.json' || !lstatSync(directory).isDirectory() || !lstatSync(homeFile).isFile())
      throw Error('身体存档或所属目录无效');
    // 已存在的普通文件走 Body 的只读加载分支，缺档在前面拒绝，防止初始化新状态。
    new CompanionRoom(directory, () => undefined);
  } catch (cause) {
    throw Error('身体存档待核对，迁移未放行', { cause });
  }

  const applied = [];
  const skipped = [];
  for (const name of order) {
    const step = steps[name] ?? identity;
    if (step.reached()) {
      skipped.push(name);
      continue;
    }
    step.apply();
    if (!step.reached()) throw Error(`迁移步骤未达到目标：${name}`);
    applied.push(name);
  }

  if (existsSync(completionFile) && readFileSync(completionFile, 'utf8') === receipt) {
    skipped.push('completion');
  } else {
    durableWrite(completionFile, receipt);
    applied.push('completion');
  }
  return { applied, skipped, released: true };
}
