import { existsSync, readFileSync } from 'node:fs';
import { durableWrite } from '#dsh-world/life/lifeStore';

const order = ['default-layout', 'body-references', 'plan-references'];
const receipt = JSON.stringify({ completed: order }) + '\n';
const identity = { reached: () => true };

// 阶段 0 只验证续做协议。正式步骤各自根据磁盘目标判断是否完成。
export function runRoomMigration({ homeFile, completionFile }, steps = {}) {
  try {
    const home = JSON.parse(readFileSync(homeFile, 'utf8'));
    if (!Number.isFinite(Number(home?.createdAt)) || Number(home.createdAt) <= 0)
      throw Error('身体存档缺少有效创建时间');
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
