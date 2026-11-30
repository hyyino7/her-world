import {localDayStart} from '#dsh-world/memoryStore';
import {usageLabels} from '../../contracts/usage.js';
import type {PetCoreHost} from '../index.js';
import type {HomeBinding} from '../workspace.js';
import {fail} from '../tables/console.js';
import {readGaps} from './gaps.js';
import {readLedger, usageDay, type UsageRow} from './ledger.js';
import {total, add, measure, ledgerIssue, daysBefore, recoveryMarker} from './totals.js';

function newGroup({entry, preset, purpose}: UsageRow) {
  const label = /^(qq|wechat)-/.test(entry) ? '已删除的渠道入口' : usageLabels[entry];
  return {...total(), entry, preset, purpose, label};
}
export function usageReport(host: PetCoreHost, scope: HomeBinding, requested: unknown) {
  const today = usageDay(Date.now());
  const minDay = daysBefore(today, 30);
  const day = requested === undefined ? today : requested;
  if (typeof day !== 'string' || day < minDay || day > today
      || !localDayStart(day, Intl.DateTimeFormat().resolvedOptions().timeZone)) fail('INVALID_ARGUMENT');
  const gaps = readGaps(host.workspace.runtime.store, day);
  const groups = new Map<string, ReturnType<typeof newGroup>>(), prices = new Set<string>();
  const summary = total();
  let firstDay: string | null = null, recovery: string | null = null, issue: string | null = null;
  try {
    readLedger(scope.path, db => {
      firstDay = db.prepare('SELECT MIN(day) AS first FROM calls').get()!.first as string | null;
      recovery = recoveryMarker(db) ?? null;
      for (const raw of db.prepare('SELECT * FROM calls WHERE day=? ORDER BY rowid').iterate(day)) {
        const row = raw as unknown as UsageRow;
        const {entry, preset, purpose} = row, key = JSON.stringify([entry, preset, purpose]);
        const group = groups.get(key) ?? newGroup(row);
        const measured = measure(row);
        if (measured?.price.missing.length) prices.add(row.provider + ' / ' + row.model + ' · ' + measured.price.missing.join('、'));
        add(group, measured);
        add(summary, measured);
        groups.set(key, group);
      }
    });
  } catch (error) { issue = ledgerIssue(error); }
  return {day, today, minDay, firstDay, gaps, recovery, issue, groups: [...groups.values()], summary,
    prices: [...prices]};
}
