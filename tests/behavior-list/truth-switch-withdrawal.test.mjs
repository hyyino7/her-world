import assert from 'node:assert/strict';
import {resolve, join} from 'node:path';
import {rmSync,unlinkSync,writeFileSync} from 'node:fs';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {copyDatabase} from '../../scripts/lib/repo-storage.mjs';
import {settleWithdrawalIntents} from '../../dist/src/memory/withdrawal-log.js';
import {fixture,until,value} from './fixture.mjs';

const kind='memory-withdrawal-log';
const logs=f=>f.host.workspace.runtime.store.all(kind);
const input=(id,text)=>({id,role:'user',source:{kind:'user'},content:[{type:'text',text}]});
async function authored(f, key, text, options={}) {
  const turn=await f.begin('owner-b',input(key,text));
  try {return await f.tool(turn,'pet_memory_remember',{content:text,evidence_quotes:[text],...options});}
  finally {await f.end(turn);}
}
async function withdraw(f, target, revision=target.revision) {
  const turn=await f.begin('owner-b',input('withdraw-'+revision+'-'+target.memoryId,'请撤回这条合成记忆'));
  try {return await f.tool(turn,'pet_memory_forget',{memory_id:target.memoryId,expected_version:revision});}
  finally {await f.end(turn);}
}
async function withdrawWithoutReceipt(f, target) {
  const {connection}=f.host.native.memory;
  const original=connection.call;
  connection.call=async function(operation,args,...rest) {
    if (operation==='withdraw_op') throw Error('合成请求未送达');
    return original.call(this,operation,args,...rest);
  };
  try {await assert.rejects(withdraw(f,target),/合成请求未送达/);}
  finally {connection.call=original;}
}

test('TS-36 撤回工具保留完成、接受和拒绝凭据，查询失败仍保留意图',async t=>{
  const f=await fixture(t,{policy:true,memory:true,life:false,economy:false});
  const fault=join(f.root,'withdrawal-fault');
  process.env.CHATPET_MEMORY_FAULT_FILE=fault;
  t.after(()=>{delete process.env.CHATPET_MEMORY_FAULT_FILE;});
  await f.coldRestart(()=>{f.config.memory.serviceEntry=resolve('tests/memory/memory-service-fixture.py');});
  const target=await authored(f,'withdraw-target','合成旧条目');
  const other=await authored(f,'withdraw-other','合成第二条目');
  const pending=await authored(f,'withdraw-pending','合成待补条目');
  assert.deepEqual(await withdraw(f,target,target.revision+9),{reason:'version_conflict',state:'rejected'});
  assert.equal((await withdraw(f,target)).state,'settled');
  writeFileSync(fault,'tombstone');
  assert.equal((await withdraw(f,pending)).state,'pending');
  unlinkSync(fault);
  const {connection}=f.host.native.memory;
  const store=f.host.workspace.runtime.store, bank=f.host.workspace.storageId();
  const original=connection.call;
  connection.call=async function(operation,args,...rest) {
    if (operation==='withdraw_op' || operation==='withdraw_op_status') throw Error('合成连接中断');
    return original.call(this,operation,args,...rest);
  };
  await assert.rejects(withdraw(f,other),/合成连接中断/);
  assert.deepEqual(logs(f).map(row=>row.state),['rejected','completed','accepted','intent']);
  await assert.rejects(settleWithdrawalIntents(store,connection,bank,()=>{}),/合成连接中断/);
  assert.equal(logs(f).at(-1).state,'intent');
  connection.call=original;
  await settleWithdrawalIntents(store,connection,bank,()=>{});
  assert.deepEqual(logs(f).map(row=>row.state),['rejected','completed','completed','unresolved']);
  assert.ok(logs(f)[1].scope.ids.includes(target.memoryId));
  assert.ok(logs(f)[2].scope.tombstones.some(key=>key.hash===''));
});

const bankFile=f=>join(f.config.memory.dataDir,'data/memory.db');
function restoreBank(f, backup) {
  for (const suffix of ['','-wal','-shm','-journal']) rmSync(bankFile(f)+suffix,{force:true});
  copyDatabase(backup,bankFile(f));
}
function writeReplayFault(f, sql) {
  const db=new DatabaseSync(bankFile(f));
  try {db.exec(sql);}
  finally {db.close();}
}
const replayFault=`CREATE TRIGGER replay_fault BEFORE INSERT ON source_revision_tombstones
  BEGIN SELECT RAISE(ABORT, 'synthetic replay failure'); END`;
async function readyForEligibility(f) {
  const records=f.host.records.forWorkspace('world');
  assert.ok(await records.awaitWriteReady());
  const connection=f.host.native.memory.connection;
  await until(()=>connection.eligibilityEpoch() || connection.withdrawalError,'等待撤回补做结清',2000);
  assert.equal(connection.withdrawalError,undefined);
  return connection;
}

async function consoleWithdrawalNotices(f) {
  f.registry.list=()=>[f.workspace];
  f.workspace.status=async ()=>'ok';
  const {capabilities}=value(await f.settings('snapshot',{}));
  return capabilities.find(row=>row.id==='memory.records').reason.split('\n')
    .filter(line=>line.startsWith('恢复备份后') || line.startsWith('另有 '));
}

test('TS-37 恢复前身链和空散列墓碑，缺失条目和未确认意图各提示一次',async t=>{
  const f=await fixture(t,{policy:true,memory:true,life:false,economy:false,console:true});
  await readyForEligibility(f);
  const first=await authored(f,'person-before','合成人物喜欢唱歌',{kind:'人物',subject:'合成人物'});
  const backup=join(f.root,'backup','bank.db');
  await f.coldRestart(()=>copyDatabase(bankFile(f),backup));
  await readyForEligibility(f);
  const edited=await authored(f,'person-after','合成人物喜欢排练',{kind:'人物',subject:'合成人物',
    memory_id:first.memoryId,expected_version:first.revision});
  assert.notEqual(first.memoryId,edited.memoryId);
  const outside=await authored(f,'created-after','备份之后新增的条目');
  assert.equal((await withdraw(f,edited)).state,'settled');
  assert.equal((await withdraw(f,outside)).state,'settled');
  await withdrawWithoutReceipt(f,first);
  const scope=logs(f)[0].scope;
  assert.ok(scope.ids.includes(first.memoryId) && scope.ids.includes(edited.memoryId));
  assert.ok(scope.tombstones.some(key=>key.hash===''));
  await f.coldRestart(()=>restoreBank(f,backup));
  const restored=await readyForEligibility(f);
  const db=new DatabaseSync(bankFile(f),{readOnly:true});
  try {
    const predecessor=db.prepare('SELECT status,version FROM memories WHERE id=?').get(first.memoryId);
    assert.equal(predecessor.status,'invalidated');
    const deps={sources:[],memories:[{id:first.memoryId,revision:String(predecessor.version)}]};
    assert.equal(await restored.validate(deps),'ineligible');
    for (const {root,hash} of scope.tombstones) assert.ok(db.prepare(
      'SELECT 1 FROM source_revision_tombstones WHERE root_source_id=? AND content_hash=?').get(root,hash));
  } finally {db.close();}
  assert.equal(logs(f).at(-1).state,'unresolved');
  await f.coldRestart();
  await readyForEligibility(f);
  assert.deepEqual(await consoleWithdrawalNotices(f),[
    '恢复备份后补做了 1 条撤回。',
    '另有 1 条在备份里找不到，无需处理。',
    '另有 1 条撤回在恢复前没确认是否生效，没有自动补做，需要的话请重新撤回。',
  ]);
  assert.deepEqual(await consoleWithdrawalNotices(f),[]);
  await f.coldRestart();
  await readyForEligibility(f);
  assert.deepEqual(await consoleWithdrawalNotices(f),[]);
});

test('TS-38 补做失败关闭所有资格入口，日记和普通聊天仍可用',async t=>{
  const f=await fixture(t,{policy:true,memory:true,life:false,economy:false,console:true});
  await readyForEligibility(f);
  const kept=await authored(f,'kept-source','合成原话可以正常回想');
  const target=await authored(f,'target-source','合成撤回目标');
  const backup=join(f.root,'backup','bank.db');
  await f.coldRestart(()=>copyDatabase(bankFile(f),backup));
  await readyForEligibility(f);
  await withdraw(f,target);
  await f.coldRestart(()=>{
    restoreBank(f,backup);
    writeReplayFault(f,replayFault);
  });
  const records=f.host.records.forWorkspace('world');
  assert.ok(await records.awaitWriteReady());
  const connection=f.host.native.memory.connection;
  await until(()=>connection.withdrawalError,'等待合成补做失败',2000);
  assert.equal(connection.lifecycle,'ready');
  assert.equal(connection.eligibilityEpoch(),undefined);
  for (const operation of ['recall','context','read','written_people','written_episodes','materialize'])
    await assert.rejects(connection.call(operation,{}),/撤回补做尚未就绪/);
  const deps={sources:[],memories:[{id:kept.memoryId,revision:String(kept.revision)}]};
  assert.equal(await connection.validate(deps),'unknown');
  assert.deepEqual(await connection.validateEach([{key:'checkpoint',...deps}]),{checkpoint:'unknown'});
  const diary={record:'diary',key:'2026-11-15',bytes:Buffer.from('合成原话写进日记'),expected:'0',
    source:'reupgrade',requestId:'during-replay'};
  assert.equal((await records.write(diary)).exported,true);
  const search=value(await f.settings('lifeSearch',{workspaceId:'world',query:'合成原话',offset:0}));
  assert.deepEqual(search.dialogue.items,[]);
  assert.equal(search.diaries[0].excerpt,'合成原话写进日记');
  f.registry.list=()=>[f.workspace];
  f.workspace.status=async ()=>'ok';
  const snapshot=value(await f.settings('snapshot',{}));
  assert.match(snapshot.capabilities.find(row=>row.id==='memory.withdrawals').reason,/^撤回补做失败：/);
  const turn=await f.begin('owner-b',input('still-chat','普通合成聊天'));
  await f.end(turn,{text:'普通合成回复'});
  assert.equal(connection.eligibilityEpoch(),undefined);
});

test('TS-39 撤回意图转为未确认后另一条补做失败，下次成功启动仍提示一次',async t=>{
  const f=await fixture(t,{policy:true,memory:true,life:false,economy:false,console:true});
  await readyForEligibility(f);
  const unconfirmed=await authored(f,'unconfirmed-source','合成未确认条目');
  const target=await authored(f,'replay-source','合成补做条目');
  const backup=join(f.root,'backup','bank.db');
  await f.coldRestart(()=>copyDatabase(bankFile(f),backup));
  await readyForEligibility(f);
  await withdrawWithoutReceipt(f,unconfirmed);
  assert.equal((await withdraw(f,target)).state,'settled');
  assert.deepEqual(logs(f).map(row=>row.state),['intent','completed']);
  await f.coldRestart(()=>{
    restoreBank(f,backup);
    writeReplayFault(f,replayFault);
  });
  const {connection}=f.host.native.memory;
  await until(()=>connection.withdrawalError,'等待合成补做失败',2000);
  assert.equal(logs(f)[0].state,'unresolved');
  assert.equal(connection.eligibilityEpoch(),undefined);
  await f.coldRestart(()=>writeReplayFault(f,'DROP TRIGGER replay_fault'));
  await readyForEligibility(f);
  assert.deepEqual(await consoleWithdrawalNotices(f),[
    '恢复备份后补做了 1 条撤回。',
    '另有 1 条撤回在恢复前没确认是否生效，没有自动补做，需要的话请重新撤回。',
  ]);
  assert.deepEqual(await consoleWithdrawalNotices(f),[]);
});
