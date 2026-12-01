import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {fixture} from './c4-fixture.mjs';
import {install} from './c4-packages.mjs';
import {c5Offline} from './c5-offline.mjs';
import {rawLog} from './c4-sessions.mjs';
import {until} from '../../measure/lib/confinement.mjs';

const missingNotice='另有 1 条在备份里找不到，无需处理。';
const intentNotice='另有 1 条撤回在恢复前没确认是否生效，没有自动补做，需要的话请重新撤回。';

async function author(p, label, options={}) {
  const memory=p.host.native.memory;
  const bank=memory.connection;
  const content='SYNTHETIC_C5_REPLAY_'+label;
  await bank.call('observe',{source_id:label,content,revision:'1',actor_id:p.config.ownerActorId});
  const entry=await bank.call('propose',{operation_id:label,content,sources:[{id:label,revision:'1'}],
    kind:'person',subject:options.subject ?? label,evidence_quotes:[content],...options});
  return {id:entry.id,revision:entry.metadata.pet_version ?? entry.version};
}

async function withdraw(p, agent, entry, interrupt=false) {
  const callId='c5-withdraw-'+randomUUID(), {createUserMessage}=await p.load('dsh-llm');
  const connection=p.host.native.memory.connection, original=connection.call;
  if (interrupt) connection.call=function(operation,...args) {
    if (operation==='withdraw_op') throw Error('C5_SYNTHETIC_INTERRUPTED_INTENT');
    return original.call(this,operation,...args);
  };
  let called=false;
  p.trace.step.id=callId;
  p.trace.reply=()=> {
    if (called) return {text:'SYNTHETIC_C5_REPLAY_TOOL_END'};
    called=true;
    return {id:callId,name:'pet_memory_forget',input:{memory_id:entry.id,expected_version:entry.revision}};
  };
  try {
    await agent.followup(createUserMessage({source:{kind:'user'},content:[{type:'text',text:'请撤回这条合成记忆。'}]}));
    await agent.whenIdle();
    assert.ok(await p.ctx.sessions.flush(agent.session));
    const {events}=await rawLog(p,agent.id);
    const result=events.findLast(event=>event.type==='tool/result' && event.data.message.toolCallId===callId);
    assert.ok(result);
    assert.equal(Boolean(result.data.message.isError),interrupt);
    if (!interrupt) assert.equal(JSON.parse(result.data.message.content[0].text).state,'settled');
  } finally {connection.call=original;}
}

export async function exerciseRestore(p,state,stage,records,api) {
  const {oldRead,checkBankRecords,checkExports,evidence,writeRecord,self,diary,snapshot,nextDiary,initial}=api;
  const bank=p.host.native.memory.connection;
  switch(stage) {
    case 'seed-old':
      await oldRead(p,initial.get(self));
      break;
    case 'seed-person':
      assert.equal(records.mode,'file');
      assert.equal(await records.call('record_migration_read'),null);
      await p.host.native.memory.prepare(state.home);
      state.replay={first:await author(p,'first'),predecessor:await author(p,'person')};
      break;
    case 'restored-old':
      checkExports(p);
      await oldRead(p,initial.get(self));
      break;
    case 'restored-current':
      await checkBankRecords(p,records);
      await evidence(p,state);
      break;
    case 'withdraw-after-backup': {
      await p.host.native.memory.prepare(state.home);
      const updated=await author(p,'person-update',{subject:'person',
        memory_id:state.replay.predecessor.id,expected_version:state.replay.predecessor.revision});
      const created=await author(p,'created-after');
      const {sessionId}=await p.ctx.sessionController.create({workspaceId:p.workspace.id,agentPreset:'chatpet-companion-face'});
      const {agent}=await p.ctx.sessionController.resolveAgent(sessionId);
      assert.ok(agent);
      for (const entry of [state.replay.first,updated,created]) await withdraw(p,agent,entry);
      await withdraw(p,agent,state.replay.first,true);
      const log=p.host.workspace.runtime.store.all('memory-withdrawal-log');
      assert.deepEqual(log.map(row=>row.state),['completed','completed','completed','intent']);
      assert.ok(log[1].scope.ids.includes(state.replay.predecessor.id));
      await writeRecord(records,self,Buffer.from('SYNTHETIC_C5_WRITTEN_AFTER_BACKUP'),'1');
      break;
    }
    case 'verify-withdrawals': {
      await until(()=>p.withdrawalProbe?.entered,'C5_REPLAY_RPC_NOT_REACHED');
      assert.equal(bank.eligibilityEpoch(),undefined,'C5_REPLAY_GATE_OPEN_TOO_EARLY');
      assert.equal(bank.lifecycle,'ready');
      p.withdrawalProbe.release();
      await until(()=>bank.eligibilityEpoch() || bank.withdrawalError,'C5_REPLAY_NOT_COMPLETE');
      assert.equal(bank.withdrawalError,undefined);
      assert.deepEqual(await p.host.records.takeNoticeMessages(p.workspace.id),[
        '恢复备份后补做了 2 条撤回。',missingNotice,intentNotice,
      ]);
      const db=new DatabaseSync(join(p.config.memory.dataDir,'data/memory.db'),{readOnly:true});
      try {
        const status=db.prepare('SELECT status FROM memories WHERE id=?');
        assert.equal(status.get(state.replay.first.id)?.status,'invalidated');
        assert.equal(status.get(state.replay.predecessor.id)?.status,'invalidated');
      } finally {db.close();}
      await evidence(p,state);
      await checkBankRecords(p,records);
      break;
    }
    case 'edit-before-restore':
      await writeRecord(records,self,Buffer.from('SYNTHETIC_C5_EDITED_BEFORE_RESTORE'),'1');
      await writeRecord(records,nextDiary,Buffer.from('SYNTHETIC_C5_AFTER_BACKUP_DIARY'),'0');
      break;
    case 'edit-old': {
      await oldRead(p,initial.get(self));
      const form=await p.host.records.readSelf(p.workspace.id);
      await p.host.records.saveSelf(p.workspace.id,form.revision,'SYNTHETIC_C5_OLD_WRITE');
      writeFileSync(join(p.root,'.chatpet',diary),'SYNTHETIC_C5_OLD_DIARY');
      break;
    }
    case 'verify-old-edits':
      await checkBankRecords(p,records,{[self]:['1',Buffer.from('SYNTHETIC_C5_OLD_WRITE')],
        [diary]:['1',Buffer.from('SYNTHETIC_C5_OLD_DIARY')]});
      for (const [record,key] of [['self','self'],['diary',diary.slice(6,-3)],['self-snapshot',snapshot.slice(13,-3)]])
        assert.equal((await records.call('record_versions',{record,key})).length,1);
      break;
    default: assert.fail('C5_UNKNOWN_RESTORE_STAGE');
  }
}

export async function runRestoreCases({tag,baseline,candidate,app,scripts,env,deps,run,record}) {
  for (const scenario of ['abandon','crash','withdrawals','edit']) {
    const dir=realpathSync(mkdtempSync(join(tmpdir(),'her-world-c5-restore-')));
    let stage='baseline';
    try {
      fixture(dir);
      const offline=c5Offline(dir,app,scripts,env,baseline);
      let installed;
      const select=pkg=>{
        if (installed!==pkg) install(dir,pkg,deps,env);
        installed=pkg;
      };
      const phase=async (pkg,next,extra)=>{
        stage=next;select(pkg);
        await run(dir,pkg,next,scenario,extra);
        record({tag,scenario,stage,status:'通过'});
      };
      const check=(next,action)=>{
        stage=next;
        action();
        record({tag,scenario,stage,status:'通过'});
      };
      await phase(baseline,'baseline');
      if (scenario==='withdrawals') {
        await phase(candidate,'seed-person');
        await phase(baseline,'seed-old');
      }
      const backup=join(dir,'old-backup');
      check('repair-receipt',()=>offline.repair());
      check('create-backup',()=>offline.create(backup,scenario==='abandon' && tag==='v0.12.0'));
      if (scenario==='abandon') await phase(candidate,'hot');
      if (scenario==='crash') {
        await phase(candidate,'crash');
        check('setup-refuses-export',()=>offline.setupReason('records-export-pending'));
        await phase(candidate,'recover');
        check('setup-export-current',()=>offline.setupReason('device-runtime-invalid'));
      }
      if (scenario==='withdrawals') await phase(candidate,'withdraw-after-backup');
      if (scenario==='edit') await phase(candidate,'edit-before-restore');

      stage='restore-old-backup';
      select(baseline);
      check(stage,()=>{
        const report=offline.restore(backup,join(dir,'before-restore'));
        if (scenario==='withdrawals')
          assert.ok(report.preservedJournals.includes('core records:memory-withdrawal-log'));
      });
      await phase(baseline,'restored-old');
      if (scenario==='crash') {
        await phase(candidate,'restored-current');
        const bankFile=join(dir,'workspace/.chatpet/data/memory/data/memory.db');
        check('setup-refuses-migration',()=>{
          const db=new DatabaseSync(bankFile);
          try {db.exec("UPDATE pet_record_migration SET phase='imported'");} finally {db.close();}
          offline.setupReason('records-migration-incomplete');
        });
        check('setup-refuses-invalid-bank',()=>{
          for (const suffix of ['-wal','-shm','-journal']) rmSync(bankFile+suffix,{force:true});
          writeFileSync(bankFile,'SYNTHETIC_C5_CORRUPT_BANK');
          offline.setupReason('records-state-unknown');
        });
      }
      if (scenario==='withdrawals') await phase(candidate,'verify-withdrawals',{withdrawalProbe:true});
      if (scenario==='edit') {
        await phase(baseline,'edit-old');
        await phase(candidate,'verify-old-edits');
        await phase(candidate,'verify-old-edits',{repeat:true});
      }
    } catch(error) {
      record({tag,scenario,stage,status:'失败',detail:error.message});
      if (error.message==='ENV_DSH_RUNNING') break;
    } finally {rmSync(dir,{recursive:true,force:true});}
  }
}
