import assert from 'node:assert/strict';
import {resolve, join} from 'node:path';
import {unlinkSync,writeFileSync} from 'node:fs';
import test from 'node:test';
import {settleWithdrawalIntents} from '../../dist/src/memory/withdrawal-log.js';
import {fixture} from './fixture.mjs';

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
