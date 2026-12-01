import assert from 'node:assert/strict';
import {existsSync, mkdirSync, readFileSync, statSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import test from 'node:test';
import {NativeMemory} from '../../dist/src/core/native/memory.js';
import {migrateRecords, SELF_RECORD as self} from '../../dist/src/memory/records/migrate.js';
import {recordPath, sha256} from '../../dist/src/memory/records/store.js';
import {fixture, signal, until, value} from './fixture.mjs';

const setup = (t, options={}) => fixture(t,{policy:true, life:false, economy:false, memory:true, ...options});
const diary = (key='2026-11-15') => ({record:'diary',key});
const snapshot = {record:'self-snapshot', key:'2026-11-15'};
const file = (f, key=self) => join(f.repo,'.chatpet',recordPath(key));
const bytes = text => Buffer.from(text);
const contents = bytes('\ufeff合成记录\r\n\r\n');
const ready = async (f, mode='bank') => {
  const binding=f.host.workspace.homeScope(), records=f.host.records.forWorkspace(binding.workspaceId);
  assert.ok(await records.awaitWriteReady());
  assert.equal(f.host.native.companionPorts.get('recordsReady')(binding),true);
  assert.equal(records.mode,mode);
  return records;
};
const version = async (records,key=self) => (await records.read(key))?.version;
const history = (records,key=self) => records.call('record_versions',key);
const ledger = async (records,key=self) => (await records.bankIndex()).exports.find(row=>row.path===recordPath(key));
const write = (records,key,raw,expected,requestId,publish=true) => records.writeBank({
  ...key,bytes:raw,expected,requestId,source:'reupgrade',
},publish);
function configureBank(f) {
  f.config.memory={python:resolve('.venv/bin/python'),dataDir:join(f.repo,'.chatpet/data/memory')};
}
async function checkRecord(f, records, key, expected, raw) {
  const found=await records.read(key);
  assert.equal(found?.version,expected);
  assert.deepEqual(found?.bytes,raw);
  assert.deepEqual(readFileSync(file(f,key)),raw);
  const receipt=await ledger(records,key);
  assert.equal(receipt?.confirmed_version,Number(expected));
  assert.equal(receipt?.confirmed_sha256,sha256(raw));
  assert.equal(receipt?.target_version,null);
}

test('TS-1 文件模式留下的原始字节在配置 Bank 后只迁移一次', async t => {
  const f=await setup(t,{memory:false}), records=await ready(f,'file');
  const writeSelf=await records.write({...self,bytes:contents,expected:'0',requestId:'file-self',source:'console'});
  assert.equal(writeSelf.status,'written');
  assert.equal(writeSelf.entry.version.length,12);
  const samples=[[self,contents],[diary(),Buffer.alloc(0)],[diary('2026-11-14'),Buffer.from([0xff,0x0a])],[snapshot,contents]];
  for(const [key,raw] of samples.slice(1))writeFileSync(file(f,key),raw);
  await f.coldRestart(()=>configureBank(f));
  for(let i=0;i<2;i++){
    const bank=await ready(f);
    const migration=await bank.call('record_migration_read');
    assert.equal(migration.phase,'switched');
    assert.equal(migration.manifest.files.length,samples.length);
    for(const [key,raw] of samples){
      await checkRecord(f,bank,key,'1',raw);
      assert.equal((await history(bank,key)).length,1);
      assert.deepEqual(readFileSync(join(f.repo,'.chatpet/data/memory/records-migration',migration.manifest.backup,recordPath(key))),raw);
    }
    if(i===0)await f.coldRestart();
  }
});

test('TS-2 迁移提交后遗失回执，冷启动从清单续做且不重复建版', async t => {
  let hot=true;
  const f=await setup(t,{configure(services){
    if(hot)services.set('appReady',{onReady(listener){listener();return ()=>{};}});
  }});
  const records=await ready(f,'file');
  writeFileSync(file(f),contents);
  const bank=records.bank;
  records.bank=async (operation,args,validate)=>{
    const receipt=await bank(operation,args,validate);
    if(operation==='record_write')throw Error('synthetic lost migration response');
    return receipt;
  };
  await assert.rejects(migrateRecords(records,true),/无法迁入/);
  records.bank=bank;
  const before=await records.call('record_migration_read');
  assert.equal(before.phase,'copied');
  assert.equal(before.manifest.files[0].disposition,undefined);
  assert.equal((await history(records)).length,1);
  await f.coldRestart(()=>{hot=false;});
  const resumed=await ready(f);
  assert.equal((await resumed.call('record_migration_read')).manifest.backup,before.manifest.backup);
  await checkRecord(f,resumed,self,'1',contents);
  assert.equal((await history(resumed)).length,1);
});

test('TS-3 热装载写文件并提示重启，下一次冷启动才迁移', async t => {
  const f=await setup(t,{memory:false});
  await ready(f,'file');
  await f.restart(()=>configureBank(f));
  const hot=await ready(f,'file');
  assert.match(hot.progressMessage,/重启 DSH 后迁入记忆库/);
  assert.equal(await hot.call('record_migration_read'),null);
  assert.equal((await hot.write({...self,bytes:contents,expected:'0',source:'owner',requestId:'hot-write'})).status,'written');
  assert.deepEqual(readFileSync(file(f)),contents);
  await f.coldRestart();
  await checkRecord(f,await ready(f),self,'1',contents);
});

test('TS-4 提交早于导出，重启核对旧散列并补导出当前版', async t => {
  const f=await setup(t), records=await ready(f);
  await write(records,self,contents,'0','first');
  const changed=bytes('合成第二版');
  // Leave the last export behind a real SQLite transaction.
  await write(records,self,changed,'1','second',false);
  assert.deepEqual(readFileSync(file(f)),contents);
  assert.equal((await ledger(records)).target_version,2);
  assert.equal((await ledger(records)).confirmed_version,1);
  const reconcile=records.reconcile;
  records.reconcile=async()=>{};
  await f.coldRestart();
  records.reconcile=reconcile;
  await checkRecord(f,await ready(f),self,'2',changed);
});

test('TS-5 rename 后确认前退出时只补账本', async t => {
  const f=await setup(t), records=await ready(f);
  const bank=records.bank;
  records.bank=(op,args,validate)=>op==='record_export_confirm' ? Promise.reject(Error('synthetic interruption')) : bank(op,args,validate);
  const saved=await write(records,self,contents,'0','rename-before-confirm');
  assert.equal(saved.status,'written');
  assert.equal(saved.exported,false);
  assert.deepEqual(readFileSync(file(f)),contents);
  assert.equal((await ledger(records)).confirmed_version,null);
  const inode=statSync(file(f)).ino;
  records.reconcile=async()=>{};
  await f.coldRestart();
  assert.equal(statSync(file(f)).ino,inode);
  await checkRecord(f,await ready(f),self,'1',contents);
});

test('TS-6 版本 2 和 3 并发提交时导出只向前', async t => {
  const f=await setup(t), records=await ready(f);
  const second=bytes('第二版'), third=bytes('第三版'), seen=[];
  await write(records,self,contents,'0','v1');
  const bank=records.bank, entered=Promise.withResolvers(), resume=Promise.withResolvers();
  records.bank=async (op,args,validate)=>{
    if(op==='record_export_confirm'){
      seen.push([args.version,readFileSync(file(f))]);
      if(args.version===2){entered.resolve();await resume.promise;}
    }
    return bank(op,args,validate);
  };
  const a=write(records,self,second,'1','v2');
  let b;
  try {
    await Promise.race([entered.promise,a]);
    b=write(records,self,third,'2','v3');
    await until(async()=>await version(records)==='3','版本 3 已入库');
    assert.deepEqual(readFileSync(file(f)),second);
  } finally {resume.resolve();}
  await Promise.all([a,b]);
  assert.deepEqual(seen[0],[2,second]);
  assert.ok(seen.length>=2);
  for(const row of seen.slice(1))assert.deepEqual(row,[3,third]);
  await checkRecord(f,records,self,'3',third);
});

test('TS-7 Console 与自述工具同时改同一版本，恢复上一版保留原字节', async t => {
  const f=await setup(t,{console:true}), records=await ready(f);
  await write(records,self,contents,'0','original');
  const active=await f.begin('owner-b');
  const current=await f.host.records.readSelf('world');
  const [consoleWrite, toolWrite]=await Promise.all([
    f.settings('self',{workspaceId:'world',expectedRevision:current.revision,text:'Console 的新内容'}),
    f.tool(active,'pet_self_write',{expected_version:'1',text:'工具的新内容'}),
  ]);
  assert.equal(Number(consoleWrite.ok)+Number(toolWrite.startsWith('已保存')),1);
  assert.equal(await version(records),'2');
  const latest=await f.host.records.readSelf('world');
  const restored=value(await f.settings('self',{restorePrevious:true,workspaceId:'world',expectedRevision:latest.revision}));
  assert.equal(restored.restoredFrom,'1');
  assert.equal(restored.revision,'3');
  await checkRecord(f,records,self,'3',contents);
  await f.end(active);
});

test('TS-8 记忆库起不来时文件仍可读，Life 就绪且记录拒写', async t => {
  const f=await setup(t,{life:true}), records=await ready(f);
  await write(records,self,contents,'0','read-only');
  await f.coldRestart(()=>{f.config.memory.serviceEntry=join(f.root,'missing.py');});
  const offline=await ready(f,'readonly');
  await f.enable();
  assert.equal(f.life.running(),true);
  const before=await offline.read(self);
  assert.deepEqual(before.bytes,contents);
  assert.equal(before.version,'');
  const active=await f.begin('owner-b');
  assert.match(await f.tool(active,'pet_self_write',{expected_version:'0',text:'禁止写入'}),/记忆库暂时不可用/);
  assert.deepEqual(readFileSync(file(f)),contents);
  await f.end(active);
});

test('TS-9 记录索引就绪之前，显式开启 Life 不会启动 home 投递', async t => {
  const direct=NativeMemory.prototype.openRecordBank;
  const entered=Promise.withResolvers(), unblock=Promise.withResolvers();
  t.mock.method(NativeMemory.prototype,'openRecordBank',async function(...args){
    entered.resolve();
    await unblock.promise;
    return direct.apply(this,args);
  });
  const f=await setup(t,{life:true});
  const binding=f.host.workspace.homeScope();
  const starting=f.enable();
  try {
    await entered.promise;
    await until(()=>JSON.parse(readFileSync(join(f.repo,'.chatpet/data/life/control.json'),'utf8')).enabled===true,
      '显式开启已保存');
    assert.equal(f.host.native.companionPorts.get('recordsReady')(binding),false);
    assert.equal(f.life.running(),false);
    assert.deepEqual(f.sent,[]);
  } finally {unblock.resolve();}
  await starting;
  assert.equal(f.host.native.companionPorts.get('recordsReady')(binding),true);
  assert.equal(f.life.running(),true);
  await until(()=>f.sent.some(row=>row.source.purpose==='first'),'Life 实际向 home 送达问候');
});

test('TS-10 A→B→A 后旧写入的迟到回执不刷新当前记录与回顾', async t => {
  const f=await setup(t), a=await ready(f), key=diary(), raw=bytes('原绑定提交');
  const bank=a.bank, committed=Promise.withResolvers(), resume=Promise.withResolvers();
  a.bank=async (op,args,validate)=>{
    const receipt=await bank(op,args,validate);
    if(op==='record_write'){committed.resolve();await resume.promise;}
    return receipt;
  };
  const old=write(a,key,raw,'0','old-A');
  const stale=assert.rejects(old);
  try {
    await Promise.race([committed.promise,old]);
    assert.equal(existsSync(file(f,key)),false);
    const b=join(f.root,'workspace-b');
    mkdirSync(b);
    await f.bind(b);
    assert.equal(await version(await ready(f),key),undefined);
    await f.bind(f.repo);
    const nextA=await ready(f);
    await checkRecord(f,nextA,key,'1',raw);
    const index=nextA.diaryStatus(key.key);
    const life=()=>f.sent.map(message=>message.id);
    const before=life();
    resume.resolve();
    await stale;
    assert.deepEqual(nextA.diaryStatus(key.key),index);
    assert.deepEqual(life(),before);
    await checkRecord(f,nextA,key,'1',raw);
  } finally {resume.resolve();await stale;}
});

test('TS-11 有 Bank 且 Memory 关闭时各主人入口读同一自述并共用导出守卫', async t => {
  const f=await setup(t,{room:true,desktop:true,memoryComponent:false}), records=await ready(f);
  await write(records,self,contents,'0','shared-self');
  const expected=(await records.read(self)).text;
  const check = async active=>{
    const {agent}=active;
    assert.equal(f.host.native.memoryFor(agent.id),undefined);
    assert.ok(!f.schemas(active).includes('pet_memory_recall'));
    const shown=active.prompt.sections.find(row=>row.name==='chatpet.self')?.text;
    assert.ok(shown?.startsWith('<我是谁.md version="1">\n'));
    assert.ok(shown.includes(expected.trim()));
    for(const key of [self,diary(),snapshot]) {
      for(const name of ['write','edit']) await assert.rejects(
        f.tool(active,name,{file_path:file(f,key),content:'不能写入导出'}),/不能直接改/);
    }
    assert.equal(await f.tool(active,'read',{file_path:file(f)}),contents.toString());
    const ordinary=join(f.repo,'regular.md');
    assert.equal(await f.tool(active,'write',{file_path:ordinary,content:'普通文件'}),'Written');
    assert.equal(readFileSync(ordinary,'utf8'),'普通文件');
    await f.end(active);
  };
  await check(await f.begin('owner-b'));
  await check(await f.begin((await f.home()).id));
  const chat=f.service('petDesktop').chat;
  const {sessionId,workspaceId}=await chat.run('open',{sessionId:await f.create('desktop-records')});
  await chat.run('send',{sessionId,workspaceId,text:'桌宠合成输入',requestId:'records-desktop'});
  await check(await f.begin(sessionId,f.agent(sessionId).inbox.nextTurn[0]));
  const room=f.service('petRoom').request('world','roomChat',{text:'Room 合成输入'},'records-room',signal());
  let agent;
  await Promise.race([room,until(()=>agent=f.agents().find(row=>row.id.startsWith('chatpet-room-')&&row.inbox.nextTurn.length),
    'Room 把输入投递到原生会话')]);
  assert.ok(agent);
  await check(await f.begin(agent.id,agent.inbox.nextTurn[0]));
  await room;
  const standard=(await f.service('sessionController').create({workspaceId:'world',agentPreset:'standard'})).sessionId;
  const ordinary=await f.begin(standard);
  for (const name of ['write','edit']) await assert.rejects(f.tool(ordinary,name,{file_path:file(f),content:'不能写入导出'}),/不能直接改/);
  assert.ok(!f.schemas(ordinary).includes('pet_self_write'));
  await f.end(ordinary);
  await checkRecord(f,records,self,'1',contents);
});
