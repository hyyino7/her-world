import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, renameSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {appendUsage, usageDay, type UsageRow} from '../../src/core/usage/ledger.js';
import {daysBefore, homeSpend} from '../../src/core/usage/totals.js';

const {fixture} = await import(new URL('../../../tests/behavior-list/fixture.mjs', import.meta.url).href);
const now = '2026-12-30T02:00:00Z';
const stamp = Date.parse(now), today = usageDay(stamp);
function record(root: string, changes: Partial<UsageRow> = {}) {
  const day = usageDay(changes.ended_at ?? stamp);
  appendUsage(root,{started_at:stamp, ended_at:stamp, day, session_id:'home', entry:'dsh', preset:'standard',
    purpose:null, provider:'deepseek', model:'deepseek-flash', requested_effort:null, outcome:'completed',
    input_miss:1e6, output:0, cache_read:null, cache_write:null, reasoning:null, ...changes});
}

test('home 增量金额随日、会话、文件身份和重建标记失效，账本读错单独报告', async t => {
  const f = await fixture(t,{life:false,economy:false,now}), scope = f.host.workspace.homeScope();
  const path = join(scope.path,'.chatpet/data/usage/ledger.sqlite');
  const home = (id='home', day=today) => homeSpend(scope,id,day);
  assert.equal(home().status,'absent');
  assert.equal(existsSync(path),false);
  record(f.repo);
  assert.equal(home().yuan,2);
  assert.equal(home().status,'recorded');
  record(f.repo,{purpose:'compaction',cache_write:3});
  record(f.repo,{model:'unknown'});
  record(f.repo,{input_miss:null,output:null});
  const sum = home();
  assert.deepEqual([sum.calls,sum.priced,sum.unpriced,sum.yuan,sum.partial,sum.missingUsage],[4,2,1,4,true,1]);
  assert.equal(home('other').status,'empty');
  assert.equal(home('home',daysBefore(today,1)).status,'empty');
  assert.deepEqual(home(),sum);
  renameSync(path,path+'.previous');
  record(f.repo,{input_miss:7e6});
  assert.equal(home().yuan,14);
  renameSync(path,path+'.replacement');
  renameSync(path+'.previous',path);
  assert.deepEqual(home(),sum);
  writeFileSync(path,'synthetic broken ledger');
  assert.equal(home().issue,'unavailable');
  record(f.repo);
  assert.deepEqual([home().status,home().calls],['recovered',1]);
  const db = new DatabaseSync(path);
  try { db.exec("UPDATE meta SET value='9' WHERE key='version'"); } finally { db.close(); }
  assert.equal(home().issue,'upgrade');
});
