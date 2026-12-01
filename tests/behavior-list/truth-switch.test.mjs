import assert from 'node:assert/strict';
import {existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {NativeMemory} from '../../dist/src/core/native/memory.js';
import {migrateRecords, SELF_RECORD as self} from '../../dist/src/memory/records/migrate.js';
import {checkRecordExports, readExportFile, recordFileKeys} from '../../dist/src/memory/records/export-check.js';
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
function updateBank(f, sql, ...parameters) {
  const db=new DatabaseSync(join(f.config.memory.dataDir,'data/memory.db'));
  try {return db.prepare(sql).run(...parameters);}
  finally {db.close();}
}
function drafts(f, key=self) {
  const db = new DatabaseSync(join(f.config.memory.dataDir,'data/memory.db'),{readOnly:true});
  try {
    return db.prepare('SELECT content FROM pet_record_draft WHERE path=?').all(recordPath(key))
      .map(row => Buffer.from(row.content));
  } finally { db.close(); }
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

test('TS-12 非普通文件与替换父目录不参加导出核对', async t => {
  const f=await setup(t), records=await ready(f);
  const first=diary(), second=diary('2026-11-14'), third=diary('2026-11-13');
  for(const [i,key] of [first,second,third,snapshot].entries())await write(records,key,contents,'0','unsafe-'+i);
  const backup=join(f.root,'original');
  writeFileSync(backup,'合成目标');
  unlinkSync(file(f,first)); symlinkSync(backup,file(f,first));
  unlinkSync(file(f,second)); linkSync(backup,file(f,second));
  unlinkSync(file(f,third)); mkdirSync(file(f,third));
  const historyDir=join(f.repo,'.chatpet/self.history'), moved=join(f.root,'moved-history');
  renameSync(historyDir,moved); mkdirSync(historyDir);
  writeFileSync(file(f,snapshot),'合成替换目录');
  await records.reconcile();
  for(const key of [first,second,third,snapshot]){
    assert.ok(records.progressMessage.includes(recordPath(key)+' 不是普通文件'));
    assert.equal(await version(records,key),'1');
  }
  assert.equal(readFileSync(backup,'utf8'),'合成目标');
  assert.equal(readFileSync(file(f,snapshot),'utf8'),'合成替换目录');
  assert.ok(statSync(file(f,third)).isDirectory());
  rmSync(historyDir,{recursive:true}); renameSync(moved,historyDir);
});

test('TS-13 第二版发布后尚未确认且第三版已入库，重启只补导出', async t => {
  const f = await setup(t), records = await ready(f);
  const second = bytes('已发布的第二版'), third = bytes('已入库的第三版');
  await write(records,self,contents,'0','target-one');
  const bank = records.bank;
  records.bank = (op,args,validate) => op === 'record_export_confirm' && args.version === 2
    ? Promise.reject(Error('synthetic interruption after rename'))
    : bank(op,args,validate);
  const saved = await write(records,self,second,'1','target-two');
  assert.equal(saved.status,'written');
  assert.equal(saved.exported,false);
  assert.deepEqual(readFileSync(file(f)),second);
  await write(records,self,third,'2','target-three',false);
  const receipt = await ledger(records);
  assert.equal(receipt.confirmed_version,1);
  assert.equal(receipt.target_version,3);
  assert.deepEqual(readFileSync(file(f)),second);
  records.reconcile = async () => {};
  await f.coldRestart();
  const resumed = await ready(f);
  await checkRecord(f,resumed,self,'3',third);
  assert.equal((await history(resumed)).length,3);
  assert.deepEqual(await resumed.takeNoticeMessages(),[]);
  assert.deepEqual(drafts(f),[]);
});

test('TS-14 文件缺失且从未确认时首次导出', async t => {
  const f=await setup(t), records=await ready(f), key=diary();
  await write(records,key,contents,'0','first-export',false);
  assert.equal(existsSync(file(f,key)),false);
  assert.equal((await ledger(records,key)).confirmed_version,null);
  await records.reconcile();
  await checkRecord(f,records,key,'1',contents);
  assert.deepEqual(await records.takeNoticeMessages(),[]);
});

test('TS-15 旧版删除文件，重导出并且提示只结清一次', async t => {
  const f=await setup(t), records=await ready(f), key=diary();
  await write(records,key,contents,'0','legacy-delete');
  unlinkSync(file(f,key));
  await f.coldRestart();
  const resumed=await ready(f);
  await checkRecord(f,resumed,key,'1',contents);
  assert.match((await resumed.takeNoticeMessages()).join(''),/删掉了 1 个/);
  assert.deepEqual(await resumed.takeNoticeMessages(),[]);
});

test('TS-16 确认版本被旧版改动时按字节导入一次', async t => {
  const f=await setup(t), records=await ready(f), changed=bytes('合成记录\r\n\r\n');
  await write(records,self,contents,'0','legacy-current');
  writeFileSync(file(f),changed);
  await records.reconcile();
  await records.reconcile();
  await checkRecord(f,records,self,'2',changed);
  assert.deepEqual((await history(records)).map(row=>row.version),[2,1]);
});

test('TS-17 旧版改动与新版未导出版本冲突时保存草稿', async t => {
  const f=await setup(t), records=await ready(f), changed=bytes('旧版改动'), current=bytes('新版改动');
  await write(records,self,contents,'0','conflict-old');
  await write(records,self,current,'1','conflict-new',false);
  writeFileSync(file(f),changed);
  await records.reconcile();
  await checkRecord(f,records,self,'2',current);
  assert.match((await records.takeNoticeMessages()).join(''),/另存了，没有生效/);
  assert.equal(updateBank(f,'UPDATE pet_record_draft SET content=content WHERE path=? AND content=?','self.md',changed).changes,1);
});

test('TS-18 旧版新增记录与同日快照只导入一次', async t => {
  const f=await setup(t), records=await ready(f), key=diary();
  writeFileSync(file(f,key),contents);
  writeFileSync(file(f,snapshot),contents);
  await records.reconcile();
  await records.reconcile();
  for(const item of [key,snapshot]) {
    await checkRecord(f,records,item,'1',contents);
    assert.equal((await history(records,item)).length,1);
  }
});

test('TS-19 同日快照被旧版覆盖时保留首份，覆盖稿留档', async t => {
  const f=await setup(t), records=await ready(f), changed=bytes('覆盖稿');
  await write(records,snapshot,contents,'0','first-snapshot');
  writeFileSync(file(f,snapshot),changed);
  await records.reconcile();
  await checkRecord(f,records,snapshot,'1',contents);
  assert.deepEqual(await records.takeNoticeMessages(),[]);
  assert.equal(updateBank(f,'UPDATE pet_record_draft SET content=content WHERE path=? AND content=?',recordPath(snapshot),changed).changes,1);
});

test('TS-20 记录有版本而缺账本时重建账本，字节不倒退', async t => {
  const f=await setup(t), records=await ready(f);
  await write(records,self,contents,'0','ledger-rebuild');
  const inode=statSync(file(f)).ino;
  assert.equal(updateBank(f,'DELETE FROM pet_record_export WHERE path=?','self.md').changes,1);
  await records.reconcile();
  assert.equal(statSync(file(f)).ino,inode);
  await checkRecord(f,records,self,'1',contents);
  const latest=bytes('新版本');
  await write(records,self,latest,'1','missing-ledger-newer',false);
  assert.equal(updateBank(f,'DELETE FROM pet_record_export WHERE path=?','self.md').changes,1);
  await records.reconcile();
  await checkRecord(f,records,self,'2',latest);
  assert.deepEqual(await records.takeNoticeMessages(),[]);
});

test('TS-21 账本孤行只报异常，保留原文件', async t => {
  const f=await setup(t), records=await ready(f);
  await write(records,self,contents,'0','orphan-ledger');
  assert.equal(updateBank(f,'DELETE FROM pet_record WHERE record=?','self').changes,1);
  await records.reconcile();
  assert.match(records.progressMessage,/导出记录和记忆库对不上/);
  assert.deepEqual(readFileSync(file(f)),contents);
  assert.equal(await version(records),undefined);
  assert.equal((await ledger(records)).confirmed_version,1);
});

test('TS-22 日记、自述和快照不进入召回、翻看与撤回候选', async t => {
  const f=await setup(t), records=await ready(f), marker='SYNTHETIC_RECORD_NOT_A_MEMORY';
  for(const [i,key] of [self,diary(),snapshot].entries())await write(records,key,bytes(marker),'0',marker+i);
  const bank=f.service('petMemory').connection;
  assert.ok(!(await bank.call('recall',{query:marker,limit:30})).records.some(row=>row.memory.content.includes(marker)));
  const turn=await f.begin('owner-b');
  assert.doesNotMatch(await f.tool(turn,'pet_memory_browse',{day:diary().key}),new RegExp(marker));
  for(const i of [0,1,2])await assert.rejects(bank.call('withdraw',{memory_id:marker+i,expected_version:1}),error=>[404,409].includes(error.status));
  await f.end(turn);
  for(const key of [self,diary(),snapshot])await checkRecord(f,records,key,'1',bytes(marker));
});

test('TS-24 初始化补回缺失的自述后，从记录库恢复原字节', async t => {
  const f=await setup(t,{console:true}), records=await ready(f);
  f.workspace.status=async()=>existsSync(f.workspace.path) ? 'ok' : 'missing-dir';
  await write(records,self,contents,'0','missing-self');
  unlinkSync(file(f));
  assert.equal(f.host.workspace.status().state,'unavailable');
  const preferences=value(await f.host.services.preferences.read(f.host.operator.request('records-initialize'),{}));
  const result=await f.settings('initialize',{expectedPreferencesRevision:preferences.revision});
  assert.equal(value(result).state,'ready');
  await checkRecord(f,await ready(f),self,'1',contents);
});

test('TS-25 迁移从 copied 或 imported 续做时导入新版文件字节', async t => {
  for (const phase of ['copied','imported']) await t.test(phase, async t => {
    let hot = true;
    const f = await setup(t,{configure(services) {
      if (hot) services.set('appReady',{onReady(listener){listener();return ()=>{};}});
    }});
    const records = await ready(f,'file'), created = diary('2026-11-14');
    for (const key of [self,diary(),snapshot]) writeFileSync(file(f,key),contents);
    const bank = records.bank;
    records.bank = async (op,args,validate) => {
      const result = await bank(op,args,validate);
      if (op === 'record_migration_put' && args.phase === phase) throw Error('synthetic interruption');
      return result;
    };
    await assert.rejects(migrateRecords(records,true),/synthetic interruption/);
    records.bank = bank;
    const interrupted = await records.call('record_migration_read');
    assert.equal(interrupted.phase,phase);
    assert.ok(!interrupted.manifest.files.some(row => row.path === recordPath(created)));
    const edited = bytes('\ufeff迁移暂停后的合法修改\r\n');
    for (const key of [self,diary(),snapshot,created]) writeFileSync(file(f,key),edited);
    await f.coldRestart(() => { hot = false; });
    const resumed = await ready(f);
    for (const key of [self,diary(),snapshot]) {
      await checkRecord(f,resumed,key,'2',edited);
      assert.deepEqual((await resumed.read(key,'1')).bytes,contents);
    }
    await checkRecord(f,resumed,created,'1',edited);
    assert.deepEqual(await resumed.takeNoticeMessages(),[]);
  });
});

test('TS-26 保存设置后同一绑定仍就绪并保留日记请求号', async t => {
  for (const memory of [true,false]) await t.test(memory ? '有 Bank' : '文件模式', async t => {
    const f = await setup(t,{memory,console:true}), records = await ready(f,memory ? 'bank' : 'file');
    f.workspace.status = async () => 'ok';
    f.workspace.title = 'Synthetic';
    const active = await f.begin('owner-b');
    assert.match(await f.tool(active,'pet_diary_write',{day:diary().key,text:'保存设置前的合成日记'}),/已保存/);
    await f.end(active);
    const before = records.diaryStatus(diary().key);
    assert.ok(before?.nonempty && before.requestId);
    const {revision,conversation} = value(await f.host.services.preferences.read(f.host.operator.request('read-settings'),{}));
    const saved = value(await f.settings('preferences',{expectedRevision:revision,workspaceId:'world',
      conversation:{...conversation,maxSteps:conversation.maxSteps + 1}}));
    assert.ok(saved.revision > revision);

    const binding = f.host.workspace.homeScope();
    assert.equal(f.host.native.companionPorts.get('recordsReady')(binding),true);
    const current = f.host.records.forWorkspace(binding.workspaceId);
    assert.deepEqual(current.diaryStatus(diary().key),before);
    const updated = await f.begin('owner-b');
    assert.match(await f.tool(updated,'pet_diary_write',{
      day:diary().key,text:'保存设置后的合成日记',expected_version:before.version,
    }),/已保存/);
    await f.end(updated);
  });
});

test('TS-28 磁盘字节属于历史版本时只重新导出当前版', async t => {
  const f = await setup(t), records = await ready(f);
  const second = bytes('已确认的第二版');
  await write(records,self,contents,'0','known-v1');
  await write(records,self,second,'1','known-v2');
  assert.equal((await ledger(records)).confirmed_version,2);
  writeFileSync(file(f),contents);

  await records.reconcile();
  await checkRecord(f,records,self,'2',second);
  assert.equal((await history(records)).length,2);
  assert.deepEqual(await records.takeNoticeMessages(),[]);
  assert.deepEqual(drafts(f),[]);
});

test('TS-29 新工具发布自述前保留直接改动的字节并提示一次', async t => {
  const f = await setup(t), records = await ready(f);
  const first = await f.begin('owner-b');
  assert.equal(await f.tool(first,'pet_self_write',{text:'合成第一版',expected_version:'0'}),'已保存：自述第 1 版。');
  await f.end(first);
  assert.deepEqual(drafts(f),[]);
  assert.deepEqual(await records.takeNoticeMessages(),[]);

  const edit = bytes('\ufeff编辑器直接改的内容\r\n\r\n');
  writeFileSync(file(f),edit);
  const second = await f.begin('owner-b'), text = '工具提交的第二版';
  assert.equal(await f.tool(second,'pet_self_write',{text,expected_version:'1'}),'已保存：自述第 2 版。');
  await f.end(second);
  await checkRecord(f,records,self,'2',bytes(text));
  assert.deepEqual(drafts(f),[edit]);
  assert.deepEqual(await records.takeNoticeMessages(),[
    '降级期间改过的 self.md 和新版的修改冲突，旧版改的内容另存了，没有生效。',
  ]);
  await records.reconcile();
  assert.deepEqual(drafts(f),[edit]);
  assert.deepEqual(await records.takeNoticeMessages(),[]);
});

test('TS-30 换包核对区分文件模式、迁移中、已经切换及状态未知', async t => {
  const f=await setup(t,{configure(services){
    services.set('appReady',{onReady(listener){listener();return ()=>{};}});
  }});
  const records=await ready(f,'file');
  const status=async () => {
    const phase=(await records.call('record_migration_read'))?.phase ?? null;
    const files=new Map(recordFileKeys(records.scope.directory).map(key =>
      [recordPath(key),readExportFile(()=>records.file(key))]));
    return checkRecordExports({schema:'complete',phase,files,...await records.bankIndex()});
  };
  assert.deepEqual(await status(),{state:'file',ok:true,total:0,pending:[]});
  writeFileSync(file(f),contents);
  await migrateRecords(records,true);
  const migration=await records.call('record_migration_read');
  assert.deepEqual(await status(),{state:'switched',ok:true,total:1,pending:[]});
  writeFileSync(file(f,diary()),Buffer.alloc(0));
  assert.deepEqual((await status()).pending,[{path:recordPath(diary()),reason:'旧版内容尚未导入记忆库。'}]);
  unlinkSync(file(f,diary()));
  await write(records,diary(),contents,'0','prepare-export-diary');
  const diaryFile=file(f,diary());
  linkSync(diaryFile,diaryFile+'.old');
  assert.equal((await status()).pending[0].reason,'不是普通文件，没有处理。');
  unlinkSync(diaryFile+'.old');
  for (const phase of ['copied','imported','exported']) {
    updateBank(f,'UPDATE pet_record_migration SET phase=?',phase);
    assert.equal((await status()).state,'migrating');
  }
  updateBank(f,'DELETE FROM pet_record_migration');
  assert.equal((await status()).state,'unknown');
  updateBank(f,'INSERT INTO pet_record_migration (workspace_id,phase,manifest) VALUES (?,?,?)',
    f.host.workspace.storageId(),migration.phase,JSON.stringify(migration.manifest));
});

test('TS-31 准备换包等已接单导出完成并对账，新写入等待核对结束', async t => {
  const f=await setup(t);
  const records=await ready(f);
  const bank=records.bank;
  let releaseWrite, releaseCheck, enteredWrite, enteredCheck;
  const writePaused=new Promise(resolve=>{enteredWrite=resolve;});
  const checkPaused=new Promise(resolve=>{enteredCheck=resolve;});
  const allowWrite=new Promise(resolve=>{releaseWrite=resolve;});
  const allowCheck=new Promise(resolve=>{releaseCheck=resolve;});
  t.after(()=>{releaseWrite();releaseCheck();});
  records.bank=async (operation,args,validate)=>{
    if (operation==='record_export_confirm' && args.record==='self' && args.version===1) {
      enteredWrite();
      await allowWrite;
    }
    if (operation==='record_migration_read') {
      enteredCheck();
      await allowCheck;
    }
    return bank(operation,args,validate);
  };
  const first=records.write({...self,bytes:contents,expected:'0',requestId:'in-flight',source:'console'});
  await writePaused;
  const check=records.prepareSwap();
  assert.equal(records.prepareSwap(),check);
  const fresh=bytes('核对期间的旧版合成日记');
  writeFileSync(file(f,diary()),fresh);
  const later=records.snapshot('2026-11-16',()=>{});
  assert.equal((await ledger(records))?.target_version,1);
  releaseWrite();
  assert.equal((await first).exported,true);
  await checkPaused;
  assert.equal(existsSync(file(f,{...snapshot,key:'2026-11-16'})),false);
  releaseCheck();
  assert.deepEqual(await check,{state:'switched',ok:true,total:2,pending:[]});
  assert.deepEqual((await records.read(diary())).bytes,fresh);
  assert.deepEqual(readFileSync(await later),contents);
});
